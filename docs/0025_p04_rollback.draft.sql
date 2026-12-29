-- P0.4 rollback: isolated-only rehearsal. Restores old weaker controls; not a security fix.
-- Requires operational writes stopped and explicit authorization before any real intervention.
BEGIN;
GRANT INSERT ON public.hotel_members TO authenticated;
DROP TRIGGER closed_stay_guard ON public.hotel_reservations;
DROP TRIGGER member_invitation_guard ON public.hotel_members;
DROP TRIGGER suite_plan_limit_hotels ON public.hotels;
DROP TRIGGER suite_plan_limit_rooms ON public.hotel_rooms;
DROP TRIGGER suite_plan_limit_members ON public.hotel_members;
DROP TRIGGER plan_capacity_lock ON public.hotels;
DROP TRIGGER plan_capacity_lock ON public.hotel_rooms;
DROP TRIGGER plan_capacity_lock ON public.hotel_members;
DROP FUNCTION public.suite_closed_stay_guard();
DROP FUNCTION public.suite_member_invitation_guard();
DROP FUNCTION public.suite_enforce_plan_limit();
DROP FUNCTION public.suite_plan_capacity_lock();
DROP FUNCTION public.suite_plan_usage(uuid);
CREATE OR REPLACE FUNCTION public.has_hotel_role(_hotel uuid, _uid uuid, _roles public.hotel_role[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT (auth.uid() IS NULL OR _uid = auth.uid()) AND (
    EXISTS (SELECT 1 FROM public.hotels h WHERE h.id = _hotel AND h.org_owner = _uid)
    OR EXISTS (SELECT 1 FROM public.hotel_members m WHERE m.hotel_id = _hotel AND m.user_id = _uid AND m.active AND m.role = ANY(_roles)))
$function$;
CREATE OR REPLACE FUNCTION public.suite_can_access(_hotel uuid, _module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND h.org_owner=auth.uid())
      OR EXISTS (SELECT 1 FROM public.hotel_members m WHERE m.hotel_id=_hotel AND m.user_id=auth.uid() AND m.active
                 AND _module = ANY(public.suite_role_modules(m.role)) AND (m.modules IS NULL OR _module = ANY(m.modules)))
$$;
CREATE OR REPLACE FUNCTION public.suite_load_operations(_hotel uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE full_guests boolean; result jsonb;
BEGIN
IF auth.uid() IS NULL OR NOT public.is_hotel_member(_hotel,auth.uid()) THEN RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
full_guests=public.has_hotel_role(_hotel,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) AND (public.suite_can_access(_hotel,'huespedes') OR public.suite_can_access(_hotel,'reservas'));
SELECT jsonb_build_object(
'guests',(SELECT COALESCE(jsonb_agg(CASE WHEN full_guests THEN data ELSE jsonb_build_object('id',id,'name',data->>'name','doc','—','phone','—','email','—','lang','—','companions','[]'::jsonb,'notes','','country','—','messaging',false) END ORDER BY id),'[]'::jsonb) FROM public.hotel_guests WHERE hotel_id=_hotel),
'reservations',(SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_reservations WHERE hotel_id=_hotel),
'tasks',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_tasks WHERE hotel_id=_hotel),
'incidents',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_incidents WHERE hotel_id=_hotel),
'room_operations',(SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_room_operations WHERE hotel_id=_hotel)) INTO result; RETURN result;
END $$;
CREATE OR REPLACE FUNCTION public.suite_api_claim_event(_integration uuid,_event_id text,_event_type text,_payload_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE h uuid; new_id uuid; existing public.suite_api_events%ROWTYPE;
BEGIN
  SELECT i.hotel_id INTO h FROM public.suite_api_integrations i WHERE i.id=_integration AND i.status='active';
  IF h IS NULL OR _event_id IS NULL OR length(_event_id)>160 OR _payload_hash !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid API event'; END IF;
  INSERT INTO public.suite_api_events(integration_id,hotel_id,event_id,event_type,direction,status,payload_hash) VALUES(_integration,h,_event_id,_event_type,'inbound','processing',_payload_hash) ON CONFLICT(integration_id,event_id) DO NOTHING RETURNING id INTO new_id;
  IF new_id IS NOT NULL THEN RETURN jsonb_build_object('kind','claimed'); END IF;
  SELECT * INTO existing FROM public.suite_api_events WHERE integration_id=_integration AND event_id=_event_id FOR UPDATE;
  IF existing.payload_hash<>_payload_hash THEN RETURN jsonb_build_object('kind','conflict'); END IF;
  IF existing.status='processing' AND existing.received_at>now()-interval '5 minutes' THEN RETURN jsonb_build_object('kind','busy'); END IF;
  IF existing.status<>'processing' THEN RETURN jsonb_build_object('kind','replay','response',existing.response,'httpStatus',existing.http_status); END IF;
  UPDATE public.suite_api_events SET status='processing',received_at=now(),processed_at=NULL,attempts=attempts+1 WHERE id=existing.id;
  RETURN jsonb_build_object('kind','claimed');
END $$;
ALTER POLICY hotels_read ON public.hotels USING (public.is_hotel_member(id,auth.uid()));
ALTER POLICY hotels_update ON public.hotels USING (public.has_hotel_role(id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]))
 WITH CHECK (public.has_hotel_role(id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]));
ALTER POLICY operational_read ON public.hotel_reservations USING (public.is_hotel_member(hotel_id,auth.uid()));
-- DRAFT rollback only. Review again against the actual pre-deployment schema.
-- Run only after explicit authorization and stopping operational writes.
-- Preserve audit rows and all operational data. Never delete history.
DROP TRIGGER IF EXISTS cleaning_integrity ON public.hotel_tasks;
DROP TRIGGER IF EXISTS maintenance_integrity ON public.hotel_tasks;
DROP TRIGGER IF EXISTS task_identity_guard ON public.hotel_tasks;
DROP TRIGGER IF EXISTS cleaning_room_integrity ON public.hotel_room_operations;
DROP TRIGGER IF EXISTS operations_audit ON public.hotel_tasks;
DROP TRIGGER IF EXISTS operations_audit ON public.hotel_incidents;
DROP POLICY IF EXISTS operations_audit_read ON public.audit_log;
DROP INDEX IF EXISTS public.audit_operations_history;
DROP FUNCTION IF EXISTS public.suite_cleaning_integrity();
DROP FUNCTION IF EXISTS public.suite_maintenance_integrity();
DROP FUNCTION IF EXISTS public.suite_cleaning_room_integrity();
DROP FUNCTION IF EXISTS public.suite_operations_audit();
DROP FUNCTION IF EXISTS public.suite_task_identity_guard();
CREATE OR REPLACE FUNCTION public.suite_apply_operations(_hotel uuid, _changes jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE c jsonb; table_name text; current_data jsonb; affected int;
BEGIN
IF auth.uid() IS NULL OR NOT public.is_hotel_member(_hotel,auth.uid()) THEN RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
IF jsonb_typeof(_changes)<>'array' OR jsonb_array_length(_changes)>200 THEN RAISE EXCEPTION 'Invalid operation batch'; END IF;
PERFORM set_config('suite.operation_batch','on',true); PERFORM pg_advisory_xact_lock(hashtextextended(_hotel::text,0));
FOR c IN SELECT value FROM jsonb_array_elements(_changes) LOOP
IF COALESCE(c->>'entity','') NOT IN ('guests','reservations','tasks','incidents','room_operations') THEN RAISE EXCEPTION 'Unknown entity'; END IF; table_name='hotel_'||(c->>'entity');
EXECUTE format('SELECT data FROM public.%I WHERE hotel_id=$1 AND id=$2 FOR UPDATE',table_name) INTO current_data USING _hotel,c->>'id';
IF current_data IS DISTINCT FROM NULLIF(c->'before','null'::jsonb) THEN RAISE EXCEPTION 'Another user changed this record; reload and retry' USING ERRCODE='40001'; END IF;
IF c->'after' IS NULL OR c->'after'='null'::jsonb THEN EXECUTE format('DELETE FROM public.%I WHERE hotel_id=$1 AND id=$2',table_name) USING _hotel,c->>'id';
ELSIF current_data IS NULL THEN EXECUTE format('INSERT INTO public.%I(hotel_id,id,data) VALUES($1,$2,$3)',table_name) USING _hotel,c->>'id',c->'after';
ELSE EXECUTE format('UPDATE public.%I SET data=$3 WHERE hotel_id=$1 AND id=$2',table_name) USING _hotel,c->>'id',c->'after'; END IF;
GET DIAGNOSTICS affected=ROW_COUNT; IF affected<>1 THEN RAISE EXCEPTION 'Operation not permitted' USING ERRCODE='42501'; END IF;
END LOOP; END $function$;
CREATE OR REPLACE FUNCTION public.suite_operational_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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
IF TG_TABLE_NAME='hotel_tasks' AND (NEW.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason']) THEN RAISE EXCEPTION 'Task fields restricted' USING ERRCODE='42501'; END IF;
IF TG_TABLE_NAME='hotel_room_operations' AND NEW.data->'oos' IS DISTINCT FROM OLD.data->'oos' THEN RAISE EXCEPTION 'Only reception or management can block rooms' USING ERRCODE='42501'; END IF; END IF;
IF auth.uid() IS NOT NULL AND TG_OP='UPDATE' AND TG_TABLE_NAME='hotel_incidents' AND NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]) AND (NEW.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) THEN RAISE EXCEPTION 'Incident fields restricted' USING ERRCODE='42501'; END IF;
NEW.version=CASE WHEN TG_OP='UPDATE' THEN OLD.version+1 ELSE 1 END; NEW.updated_by=auth.uid(); NEW.updated_at=now(); RETURN NEW;
END $function$;
ALTER POLICY operational_insert ON public.hotel_tasks TO authenticated WITH CHECK (
  (public.has_hotel_role(hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) AND public.suite_can_access(hotel_id,'tareas'))
  OR (data->>'dept'='mantenimiento' AND public.has_hotel_role(hotel_id,auth.uid(),ARRAY['maintenance']::public.hotel_role[]) AND public.suite_can_access(hotel_id,'tareas'))
);
-- Restore only grants verified before this change (28 December 2026); no new provider-table grants.
GRANT INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON public.audit_log TO authenticated;
GRANT ALL PRIVILEGES ON TABLE
  public.audit_log, public.company_worlds, public.hotel_budgets,
  public.hotel_floors, public.hotel_guests, public.hotel_incidents,
  public.hotel_invites, public.hotel_members, public.hotel_reservations,
  public.hotel_room_operations, public.hotel_rooms, public.hotel_tasks,
  public.hotels, public.profiles, public.suite_api_events,
  public.suite_api_integrations, public.suite_api_mappings,
  public.suite_api_rate_buckets, public.suite_launch_admins,
  public.suite_launch_events, public.suite_plans,
  public.suite_subscription_events, public.suite_subscriptions,
  public.user_roles TO anon;

COMMIT;
