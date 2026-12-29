-- P0.6 LOCAL ONLY. Requires 0024 + 0025 drafts; no production deployment.
-- No backfill: unknown historical moves are never invented.
CREATE FUNCTION public.suite_room_intervals(_r jsonb)
RETURNS TABLE(room text,from_day int,to_day int) LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE m jsonb; current_room text; start_day int;
BEGIN
 current_room=COALESCE(_r->'transfers'->0->>'fromRoom',_r->>'room'); start_day=(_r->>'inDay')::int;
 FOR m IN SELECT value FROM jsonb_array_elements(COALESCE(_r->'transfers','[]'::jsonb)) LOOP
  IF (m->>'day')::int>start_day THEN room=current_room; from_day=start_day; to_day=(m->>'day')::int; RETURN NEXT; END IF;
  current_room=m->>'toRoom'; start_day=(m->>'day')::int;
 END LOOP;
 IF (_r->>'outDay')::int>start_day THEN room=current_room; from_day=start_day; to_day=(_r->>'outDay')::int; RETURN NEXT; END IF;
END $$;
REVOKE ALL ON FUNCTION public.suite_room_intervals(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_room_intervals(jsonb) TO authenticated,service_role;

CREATE FUNCTION public.suite_transfer_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE previous jsonb; moves jsonb; m jsonb; n int; old_n int; current_room text; start_day int; stamp timestamptz; hotel_day int; previous_stamp timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.hotel_id::text,0));
 PERFORM 1 FROM public.hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=NEW.data->>'room' FOR UPDATE;
 previous=CASE WHEN TG_OP='UPDATE' THEN COALESCE(OLD.data->'transfers','[]'::jsonb) ELSE '[]'::jsonb END;
 moves=COALESCE(NEW.data->'transfers','[]'::jsonb);
 IF jsonb_typeof(moves)<>'array' THEN RAISE EXCEPTION 'Invalid transfer chain' USING ERRCODE='23514'; END IF;
 n=jsonb_array_length(moves); old_n=jsonb_array_length(previous);
 IF n<old_n OR (SELECT COALESCE(jsonb_agg(value ORDER BY ordinality),'[]'::jsonb) FROM jsonb_array_elements(moves) WITH ORDINALITY WHERE ordinality<=old_n) IS DISTINCT FROM previous THEN
  RAISE EXCEPTION 'Transfer history is immutable' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND n>0 THEN RAISE EXCEPTION 'Transfers require an existing stay' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  IF n>old_n AND (n<>old_n+1 OR OLD.data->>'stay'<>'inhouse' OR NEW.data->>'stay'<>'inhouse' OR OLD.data->>'status'<>'confirmed' OR NEW.data->>'status'<>'confirmed' OR NEW.data->>'room'=OLD.data->>'room') THEN
   RAISE EXCEPTION 'One transfer per active stay operation' USING ERRCODE='23514'; END IF;
  IF OLD.data->>'stay'='inhouse' AND NEW.data->>'room' IS DISTINCT FROM OLD.data->>'room' AND n<>old_n+1 THEN
   RAISE EXCEPTION 'Room change requires transfer history' USING ERRCODE='23514'; END IF;
  IF (n>0 OR OLD.data->>'stay'='inhouse') AND NEW.data->'inDay' IS DISTINCT FROM OLD.data->'inDay' THEN RAISE EXCEPTION 'Original arrival is immutable' USING ERRCODE='23514'; END IF;
  IF n>old_n AND (NEW.data->'outDay',NEW.data->'amount',NEW.data->'guestId') IS DISTINCT FROM (OLD.data->'outDay',OLD.data->'amount',OLD.data->'guestId') THEN
   RAISE EXCEPTION 'Change dates and commercial terms separately' USING ERRCODE='23514'; END IF;
 END IF;
 current_room=COALESCE(moves->0->>'fromRoom',NEW.data->>'room'); start_day=(NEW.data->>'inDay')::int;
 FOR m IN SELECT value FROM jsonb_array_elements(moves) LOOP
  IF jsonb_typeof(m)<>'object' OR m->>'day' IS NULL OR m->>'at' IS NULL OR COALESCE(m->>'id','')='' OR m->>'fromRoom' IS DISTINCT FROM current_room OR COALESCE(m->>'toRoom','')='' OR m->>'toRoom'=current_room OR COALESCE(trim(m->>'reason'),'')='' OR length(m->>'reason')>500 OR (m->>'day')::int<start_day OR (m->>'day')::int>=(NEW.data->>'outDay')::int THEN
   RAISE EXCEPTION 'Invalid transfer segment' USING ERRCODE='23514'; END IF;
  stamp=(m->>'at')::timestamptz;
  IF stamp IS NULL OR NOT isfinite(stamp) OR previous_stamp>stamp OR COALESCE(m->>'userId','')='' THEN RAISE EXCEPTION 'Transfer identity/time required' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=m->>'fromRoom') OR NOT EXISTS(SELECT 1 FROM public.hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=m->>'toRoom') THEN RAISE EXCEPTION 'Unknown transfer room' USING ERRCODE='23514'; END IF;
  current_room=m->>'toRoom'; start_day=(m->>'day')::int; previous_stamp=stamp;
 END LOOP;
 IF current_room IS DISTINCT FROM NEW.data->>'room' OR (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(moves))<>n THEN RAISE EXCEPTION 'Invalid transfer chain destination' USING ERRCODE='23514'; END IF;
 IF n>old_n THEN
  m=moves->(n-1);
  IF auth.uid() IS NULL OR m->>'userId' IS DISTINCT FROM auth.uid()::text OR NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) OR NOT public.suite_can_access(NEW.hotel_id,'reservas') THEN RAISE EXCEPTION 'Transfer access denied' USING ERRCODE='42501'; END IF;
  IF m->>'fromRoom' IS DISTINCT FROM OLD.data->>'room' THEN RAISE EXCEPTION 'Transfer origin changed' USING ERRCODE='40001'; END IF;
  SELECT (now() AT TIME ZONE COALESCE(timezone,'Europe/Madrid'))::date-date '2026-11-10' INTO hotel_day FROM public.hotels WHERE id=NEW.hotel_id AND NOT archived;
  IF (m->>'day')::int IS DISTINCT FROM hotel_day OR abs(extract(epoch FROM (m->>'at')::timestamptz-now()))>300 THEN RAISE EXCEPTION 'Transfer must occur now in the hotel calendar' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.hotel_room_operations WHERE hotel_id=NEW.hotel_id AND id=NEW.data->>'room' AND data->>'hk'='clean' AND data->>'oos'='false') OR EXISTS(SELECT 1 FROM public.hotel_incidents WHERE hotel_id=NEW.hotel_id AND data->>'room'=NEW.data->>'room' AND data->>'blocking'='true' AND data->>'status'<>'resuelta') OR EXISTS(SELECT 1 FROM public.hotel_reservations WHERE hotel_id=NEW.hotel_id AND id<>NEW.id AND data->>'room'=NEW.data->>'room' AND data->>'stay'='inhouse') THEN RAISE EXCEPTION 'Transfer destination not ready' USING ERRCODE='23P01'; END IF;
 END IF;
 -- OOS/capacity checked at the actual commit too, including external API writes.
 IF NEW.data->>'status'='confirmed' AND NEW.data->>'stay'<>'finished' AND (TG_OP='INSERT' OR NEW.data->>'room' IS DISTINCT FROM OLD.data->>'room' OR NEW.data->'pax' IS DISTINCT FROM OLD.data->'pax') THEN
  IF EXISTS(SELECT 1 FROM public.hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=NEW.data->>'room' AND capacity IS NOT NULL AND capacity<(NEW.data->>'pax')::int) THEN RAISE EXCEPTION 'Room capacity exceeded' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public.hotel_room_operations WHERE hotel_id=NEW.hotel_id AND id=NEW.data->>'room' AND data->>'oos'='true') THEN RAISE EXCEPTION 'Room out of service' USING ERRCODE='23P01'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_transfer_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER a_transfer_guard BEFORE INSERT OR UPDATE ON public.hotel_reservations FOR EACH ROW EXECUTE FUNCTION public.suite_transfer_guard();

-- Deferred: check the final batch, after origin room + cleaning task have been saved.
CREATE FUNCTION public.suite_transfer_effects() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE origin text;
BEGIN
 IF jsonb_array_length(COALESCE(NEW.data->'transfers','[]'::jsonb))>jsonb_array_length(COALESCE(OLD.data->'transfers','[]'::jsonb)) THEN
  origin=OLD.data->>'room';
  IF NOT EXISTS(SELECT 1 FROM public.hotel_room_operations WHERE hotel_id=NEW.hotel_id AND id=origin AND data->>'hk' IN ('dirty','cleaning')) OR NOT EXISTS(SELECT 1 FROM public.hotel_tasks WHERE hotel_id=NEW.hotel_id AND data->>'room'=origin AND data->>'dept'='housekeeping' AND COALESCE(data->>'kind','')<>'general' AND data->>'status' IN ('pendiente','en_proceso','bloqueada')) THEN RAISE EXCEPTION 'Transfer must save origin cleaning atomically' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.suite_transfer_effects() FROM PUBLIC,anon,authenticated;
CREATE CONSTRAINT TRIGGER transfer_effects AFTER UPDATE ON public.hotel_reservations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.suite_transfer_effects();

-- Retains all prior role/field guards; replaces only the room overlap predicate.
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
IF NEW.data->>'status'='confirmed' AND NEW.data->>'stay'<>'finished' AND EXISTS(SELECT 1 FROM public.hotel_reservations r WHERE r.hotel_id=NEW.hotel_id AND r.id<>NEW.id AND r.data->>'status'='confirmed' AND r.data->>'stay'<>'finished' AND EXISTS(SELECT 1 FROM public.suite_room_intervals(r.data) a JOIN public.suite_room_intervals(NEW.data) b ON a.room=b.room AND a.from_day<b.to_day AND b.from_day<a.to_day)) THEN RAISE EXCEPTION 'Reservation overlaps another stay' USING ERRCODE='23P01'; END IF; END IF;
IF TG_TABLE_NAME='hotel_tasks' AND (COALESCE(NEW.data->>'dept','') NOT IN ('housekeeping','mantenimiento','recepcion','revenue') OR COALESCE(NEW.data->>'status','') NOT IN ('pendiente','en_proceso','completada','bloqueada')) THEN RAISE EXCEPTION 'Invalid task'; END IF;
IF TG_TABLE_NAME='hotel_incidents' AND COALESCE(NEW.data->>'status','') NOT IN ('abierta','en_proceso','resuelta') THEN RAISE EXCEPTION 'Invalid incident'; END IF;
IF auth.uid() IS NOT NULL AND TG_OP='UPDATE' AND NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) THEN
IF TG_TABLE_NAME='hotel_tasks' AND (NEW.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason','cleanedByUserId','approvedByUserId','returnedByUserId']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason','cleanedByUserId','approvedByUserId','returnedByUserId']) THEN RAISE EXCEPTION 'Task fields restricted' USING ERRCODE='42501'; END IF;
IF TG_TABLE_NAME='hotel_room_operations' AND NEW.data->'oos' IS DISTINCT FROM OLD.data->'oos' THEN RAISE EXCEPTION 'Only reception or management can block rooms' USING ERRCODE='42501'; END IF; END IF;
IF auth.uid() IS NOT NULL AND TG_OP='UPDATE' AND TG_TABLE_NAME='hotel_incidents' AND NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]) AND (NEW.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) THEN RAISE EXCEPTION 'Incident fields restricted' USING ERRCODE='42501'; END IF;
NEW.version=CASE WHEN TG_OP='UPDATE' THEN OLD.version+1 ELSE 1 END; NEW.updated_by=auth.uid(); NEW.updated_at=now(); RETURN NEW;
END $$;

-- Non-reservation roles receive only occupancy segments, never motives/actors/amounts.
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
   ((SELECT jsonb_object_agg(key,value) FROM jsonb_each(data) WHERE key=ANY(ARRAY['id','room','inDay','outDay','checkInDate','checkOutDate','status','stay','eta'])) || jsonb_build_object('transfers',(SELECT COALESCE(jsonb_agg(jsonb_build_object('fromRoom',m->>'fromRoom','toRoom',m->>'toRoom','day',m->'day') ORDER BY ord),'[]'::jsonb) FROM jsonb_array_elements(COALESCE(data->'transfers','[]'::jsonb)) WITH ORDINALITY t(m,ord)))) END ORDER BY id),'[]'::jsonb) FROM public.hotel_reservations WHERE hotel_id=_hotel),
  'tasks',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_tasks WHERE hotel_id=_hotel),
  'incidents',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_incidents WHERE hotel_id=_hotel),
  'room_operations',(SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_room_operations WHERE hotel_id=_hotel));
END $$;

-- A reservation with room history is retained, not deleted through the operational API.
CREATE FUNCTION public.suite_transfer_delete_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF jsonb_array_length(COALESCE(OLD.data->'transfers','[]'::jsonb))>0 THEN RAISE EXCEPTION 'Transferred reservation history must be retained' USING ERRCODE='23514'; END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.suite_transfer_delete_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER transfer_delete_guard BEFORE DELETE ON public.hotel_reservations FOR EACH ROW EXECUTE FUNCTION public.suite_transfer_delete_guard();
