DROP TRIGGER transfer_delete_guard ON public.hotel_reservations;
DROP FUNCTION public.suite_transfer_delete_guard();
-- LOCAL rollback; all reservations/history remain intact. Code with transfers must not use legacy occupancy.
DROP TRIGGER transfer_effects ON public.hotel_reservations;
DROP TRIGGER a_transfer_guard ON public.hotel_reservations;
DROP FUNCTION public.suite_transfer_effects();
DROP FUNCTION public.suite_transfer_guard();
CREATE OR REPLACE FUNCTION public.suite_operational_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE room_number text;
BEGIN
IF auth.uid() IS NOT NULL AND current_setting('suite.operation_batch',true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'Use atomic operation command' USING ERRCODE='42501'; END IF;
IF jsonb_typeof(NEW.data)<>'object' OR NEW.id='' THEN RAISE EXCEPTION 'Invalid operational record'; END IF;
IF TG_OP='UPDATE' AND (NEW.hotel_id,NEW.id) IS DISTINCT FROM (OLD.hotel_id,OLD.id) THEN RAISE EXCEPTION 'Immutable operational identity' USING ERRCODE='42501'; END IF;
IF TG_TABLE_NAME='hotel_room_operations' THEN
IF NEW.data->>'number' IS DISTINCT FROM NEW.id OR COALESCE(NEW.data->>'hk','') NOT IN ('clean','dirty','inspect','cleaning') OR jsonb_typeof(NEW.data->'oos') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid room operation'; END IF; room_number=NEW.id;
ELSE
IF NEW.data->>'id' IS DISTINCT FROM NEW.id THEN RAISE EXCEPTION 'Invalid entity identity'; END IF; room_number=NEW.data->>'room'; END IF;
IF room_number IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=room_number AND NOT archived) THEN RAISE EXCEPTION 'Room not found'; END IF;
IF TG_TABLE_NAME='hotel_guests' AND COALESCE(trim(NEW.data->>'name'),'')='' THEN RAISE EXCEPTION 'Guest name required'; END IF;
IF TG_TABLE_NAME='hotel_reservations' THEN
IF COALESCE(NEW.data->>'status','') NOT IN ('confirmed','cancelled','noshow') OR COALESCE(NEW.data->>'stay','') NOT IN ('none','inhouse','finished') OR COALESCE((NEW.data->>'pax')::int,0)<1 OR COALESCE((NEW.data->>'amount')::numeric,-1)<0 OR NEW.data->>'guestId' IS NULL OR room_number IS NULL OR NEW.data->>'inDay' IS NULL OR NEW.data->>'outDay' IS NULL THEN RAISE EXCEPTION 'Invalid reservation'; END IF;
IF NEW.data->>'stay'<>'finished' AND (NEW.data->>'outDay')::int <= (NEW.data->>'inDay')::int THEN RAISE EXCEPTION 'Checkout must follow checkin'; END IF;
PERFORM pg_advisory_xact_lock(hashtextextended(NEW.hotel_id::text,0));
IF NEW.data->>'status'='confirmed' AND NEW.data->>'stay'<>'finished' AND EXISTS(SELECT 1 FROM public.hotel_reservations r WHERE r.hotel_id=NEW.hotel_id AND r.id<>NEW.id AND r.data->>'room'=room_number AND r.data->>'status'='confirmed' AND r.data->>'stay'<>'finished' AND (r.data->>'inDay')::int<(NEW.data->>'outDay')::int AND (NEW.data->>'inDay')::int<(r.data->>'outDay')::int) THEN RAISE EXCEPTION 'Reservation overlaps another stay' USING ERRCODE='23P01'; END IF; END IF;
IF TG_TABLE_NAME='hotel_tasks' AND (COALESCE(NEW.data->>'dept','') NOT IN ('housekeeping','mantenimiento','recepcion','revenue') OR COALESCE(NEW.data->>'status','') NOT IN ('pendiente','en_proceso','completada','bloqueada')) THEN RAISE EXCEPTION 'Invalid task'; END IF;
IF TG_TABLE_NAME='hotel_incidents' AND COALESCE(NEW.data->>'status','') NOT IN ('abierta','en_proceso','resuelta') THEN RAISE EXCEPTION 'Invalid incident'; END IF;
IF auth.uid() IS NOT NULL AND TG_OP='UPDATE' AND NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) THEN
IF TG_TABLE_NAME='hotel_tasks' AND (NEW.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason','cleanedByUserId','approvedByUserId','returnedByUserId']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason','cleanedByUserId','approvedByUserId','returnedByUserId']) THEN RAISE EXCEPTION 'Task fields restricted' USING ERRCODE='42501'; END IF;
IF TG_TABLE_NAME='hotel_room_operations' AND NEW.data->'oos' IS DISTINCT FROM OLD.data->'oos' THEN RAISE EXCEPTION 'Only reception or management can block rooms' USING ERRCODE='42501'; END IF; END IF;
IF auth.uid() IS NOT NULL AND TG_OP='UPDATE' AND TG_TABLE_NAME='hotel_incidents' AND NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]) AND (NEW.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) THEN RAISE EXCEPTION 'Incident fields restricted' USING ERRCODE='42501'; END IF;
NEW.version=CASE WHEN TG_OP='UPDATE' THEN OLD.version+1 ELSE 1 END; NEW.updated_by=auth.uid(); NEW.updated_at=now(); RETURN NEW;
END $$;
DROP FUNCTION public.suite_room_intervals(jsonb);

CREATE OR REPLACE FUNCTION public.suite_load_operations(_hotel uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE full_guests boolean; full_reservations boolean;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_hotel_member(_hotel,auth.uid()) THEN RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
 full_guests=public.has_hotel_role(_hotel,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) AND
  (public.suite_can_access(_hotel,'huespedes') OR public.suite_can_access(_hotel,'reservas'));
 full_reservations=public.suite_can_access(_hotel,'reservas');
 RETURN jsonb_build_object(
  'guests',CASE WHEN full_guests THEN (SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_guests WHERE hotel_id=_hotel) ELSE '[]'::jsonb END,
  'reservations',(SELECT COALESCE(jsonb_agg(CASE WHEN full_reservations THEN data ELSE
   (SELECT jsonb_object_agg(key,value) FROM jsonb_each(data) WHERE key=ANY(ARRAY['id','room','inDay','outDay','checkInDate','checkOutDate','status','stay','eta'])) END ORDER BY id),'[]'::jsonb) FROM public.hotel_reservations WHERE hotel_id=_hotel),
  'tasks',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_tasks WHERE hotel_id=_hotel),
  'incidents',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_incidents WHERE hotel_id=_hotel),
  'room_operations',(SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_room_operations WHERE hotel_id=_hotel));
END $$;
