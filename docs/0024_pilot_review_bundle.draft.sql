-- PREPARED ONLY: no production authorization. Apply this bundle once, not its constituent files separately.
BEGIN;
-- 0024 DRAFT: local validation only. Never applied to production in this phase.
-- Single consolidated change for housekeeping AND maintenance: creation permissions, cycles, incidents, history.
-- It replaces the two earlier drafts that altered the same hotel_tasks policy.
-- Additive to 0023; keeps suite_apply_operations, its hotel lock, CAS and RLS.
-- Existing historical rows remain untouched. audit_log is the existing immutable history.
CREATE FUNCTION public.suite_cleaning_integrity() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE prior text; next_status text; started timestamptz; ended timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF; -- trusted fixture/service import, not browser callers
  IF TG_OP='UPDATE' AND OLD.data->>'dept'='housekeeping' AND NEW.data->>'dept' IS DISTINCT FROM 'housekeeping' THEN
    RAISE EXCEPTION 'Cleaning department is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.data->>'dept' IS DISTINCT FROM 'housekeeping' OR NEW.data->>'kind'='general' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.hotel_id::text,0));
  prior=CASE WHEN TG_OP='UPDATE' THEN OLD.data->>'status' ELSE NULL END;
  next_status=NEW.data->>'status';
  IF TG_OP='INSERT' AND next_status NOT IN ('pendiente','en_proceso') THEN
    RAISE EXCEPTION 'Cleaning requires a start' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (OLD.data->>'room') IS DISTINCT FROM (NEW.data->>'room') THEN
      RAISE EXCEPTION 'Cleaning room is immutable' USING ERRCODE='23514';
    END IF;
    IF next_status IS DISTINCT FROM prior AND NOT (
      (prior='pendiente' AND next_status IN ('en_proceso','bloqueada')) OR
      (prior='bloqueada' AND next_status='pendiente') OR
      (prior='en_proceso' AND next_status='completada')
    ) THEN RAISE EXCEPTION 'Invalid cleaning transition' USING ERRCODE='23514'; END IF;
    IF prior IN ('en_proceso','completada') AND
      (NEW.data->'startedIso',NEW.data->'startedAt',NEW.data->'cleanedBy') IS DISTINCT FROM
      (OLD.data->'startedIso',OLD.data->'startedAt',OLD.data->'cleanedBy') THEN
      RAISE EXCEPTION 'Cleaning start is immutable' USING ERRCODE='23514';
    END IF;
    IF prior='completada' AND
      (NEW.data->'endedIso',NEW.data->'endedAt',NEW.data->'durationSec') IS DISTINCT FROM
      (OLD.data->'endedIso',OLD.data->'endedAt',OLD.data->'durationSec') THEN
      RAISE EXCEPTION 'Cleaning finish is immutable' USING ERRCODE='23514';
    END IF;
    IF (OLD.data ? 'approvedIso' OR OLD.data ? 'returnedIso') AND
      (NEW.data-ARRAY['title','comments','priority','assignee','day','dueDate','deadline']) IS DISTINCT FROM
      (OLD.data-ARRAY['title','comments','priority','assignee','day','dueDate','deadline']) THEN
      RAISE EXCEPTION 'Cleaning review is immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF next_status='en_proceso' AND prior IS DISTINCT FROM 'en_proceso' THEN
    IF COALESCE(NEW.data->>'startedIso','')='' OR COALESCE(NEW.data->>'cleanedBy','')='' THEN
      RAISE EXCEPTION 'Cleaning start time and actor required' USING ERRCODE='23514';
    END IF;
    started=(NEW.data->>'startedIso')::timestamptz;
    IF NOT isfinite(started) THEN RAISE EXCEPTION 'Invalid cleaning start time' USING ERRCODE='23514'; END IF;
  END IF;
  IF next_status='completada' AND prior IS DISTINCT FROM 'completada' THEN
    IF prior IS DISTINCT FROM 'en_proceso' OR COALESCE(OLD.data->>'startedIso','')='' OR COALESCE(NEW.data->>'endedIso','')='' THEN
      RAISE EXCEPTION 'Cleaning requires a saved start before finish' USING ERRCODE='23514';
    END IF;
    started=(OLD.data->>'startedIso')::timestamptz; ended=(NEW.data->>'endedIso')::timestamptz;
    IF NOT isfinite(started) OR NOT isfinite(ended) OR ended<started OR
       COALESCE((NEW.data->>'durationSec')::numeric,-1) <> round(extract(epoch FROM ended-started)) THEN
      RAISE EXCEPTION 'Cleaning timer is inconsistent' USING ERRCODE='23514';
    END IF;
  END IF;
  IF next_status IN ('pendiente','bloqueada') AND (NEW.data ? 'startedIso' OR NEW.data ? 'endedIso') OR
     next_status='en_proceso' AND (NEW.data ? 'endedIso' OR NEW.data ? 'durationSec') THEN
    RAISE EXCEPTION 'Cleaning timestamps do not match status' USING ERRCODE='23514';
  END IF;
  IF (NEW.data ? 'approvedIso' OR NEW.data ? 'returnedIso') AND next_status<>'completada' OR
     (NEW.data ? 'approvedIso' AND NEW.data ? 'returnedIso') THEN
    RAISE EXCEPTION 'Invalid cleaning review' USING ERRCODE='23514';
  END IF;
  IF next_status IN ('pendiente','en_proceso','bloqueada') AND EXISTS (
    SELECT 1 FROM public.hotel_tasks t WHERE t.hotel_id=NEW.hotel_id AND t.id<>NEW.id
      AND t.data->>'room'=NEW.data->>'room' AND t.data->>'dept'='housekeeping' AND COALESCE(t.data->>'kind','')<>'general'
      AND t.data->>'status' IN ('pendiente','en_proceso','bloqueada')
  ) THEN RAISE EXCEPTION 'Another cleaning cycle is open for this room' USING ERRCODE='40001'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_cleaning_integrity() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cleaning_integrity BEFORE INSERT OR UPDATE ON public.hotel_tasks
FOR EACH ROW EXECUTE FUNCTION public.suite_cleaning_integrity();

-- Maintenance keeps its own cycle: started before finished, never reopened, never moved to another room or department.
CREATE FUNCTION public.suite_maintenance_integrity() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE prior text; next_status text;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.data->>'dept'='mantenimiento' AND
     (NEW.data->'dept',NEW.data->'room',NEW.data->'incidentId') IS DISTINCT FROM (OLD.data->'dept',OLD.data->'room',OLD.data->'incidentId') THEN
    RAISE EXCEPTION 'Maintenance task identity is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.data->>'dept' IS DISTINCT FROM 'mantenimiento' THEN RETURN NEW; END IF;
  prior=CASE WHEN TG_OP='UPDATE' THEN OLD.data->>'status' ELSE NULL END; next_status=NEW.data->>'status';
  IF TG_OP='INSERT' AND next_status<>'pendiente' THEN RAISE EXCEPTION 'Maintenance starts as pending' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND next_status IS DISTINCT FROM prior AND NOT (
    (prior='pendiente' AND next_status IN ('en_proceso','bloqueada')) OR (prior='bloqueada' AND next_status='pendiente') OR
    (prior='en_proceso' AND next_status='completada')) THEN RAISE EXCEPTION 'Invalid maintenance transition' USING ERRCODE='23514'; END IF;
  IF next_status='en_proceso' AND COALESCE(NEW.data->>'startedAt','')='' OR
     next_status='completada' AND prior IS DISTINCT FROM 'completada' AND COALESCE(NEW.data->>'endedAt','')='' THEN
    RAISE EXCEPTION 'Maintenance time required' USING ERRCODE='23514'; END IF;
  IF prior='completada' AND (NEW.data->'startedAt',NEW.data->'endedAt') IS DISTINCT FROM (OLD.data->'startedAt',OLD.data->'endedAt') THEN
    RAISE EXCEPTION 'Maintenance finish is immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_maintenance_integrity() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER maintenance_integrity BEFORE INSERT OR UPDATE ON public.hotel_tasks
FOR EACH ROW EXECUTE FUNCTION public.suite_maintenance_integrity();

-- One creation policy. Management and reception: any task. Each operating department: its own.
-- Any member with Tareas: only the pending maintenance task of the incident reported in the same batch
-- (suite_apply_operations verifies that the incident really exists and points back to the task).
ALTER POLICY operational_insert ON public.hotel_tasks TO authenticated WITH CHECK (
  public.suite_can_access(hotel_id,'tareas') AND (
    public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['owner','director','reception']::public.hotel_role[])
    OR (data->>'dept'='mantenimiento' AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['maintenance']::public.hotel_role[]))
    OR (data->>'dept'='housekeeping' AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['housekeeping']::public.hotel_role[]))
    OR (data->>'dept'='mantenimiento' AND data->>'status'='pendiente' AND COALESCE(data->>'incidentId','')<>'' AND public.is_hotel_member(hotel_id,(select auth.uid())))
  )
);

-- Room transitions must be backed by the corresponding persisted task in the same atomic batch.
CREATE FUNCTION public.suite_cleaning_room_integrity() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE prior text; next_state text;
BEGIN
  IF auth.uid() IS NULL OR TG_OP<>'UPDATE' THEN RETURN NEW; END IF;
  prior=OLD.data->>'hk'; next_state=NEW.data->>'hk';
  IF prior=next_state THEN RETURN NEW; END IF;
  IF NOT ((prior IN ('clean','dirty') AND next_state IN ('dirty','cleaning')) OR
          (prior='cleaning' AND next_state='inspect') OR
          (prior='inspect' AND next_state IN ('clean','dirty'))) THEN
    RAISE EXCEPTION 'Invalid room cleaning transition' USING ERRCODE='23514';
  END IF;
  IF next_state IN ('cleaning','inspect','clean') AND NOT EXISTS (
    SELECT 1 FROM public.hotel_tasks t WHERE t.hotel_id=NEW.hotel_id
      AND t.data->>'room'=NEW.id AND t.data->>'dept'='housekeeping' AND COALESCE(t.data->>'kind','')<>'general'
      AND CASE next_state
        WHEN 'cleaning' THEN t.data->>'status'='en_proceso'
        WHEN 'inspect' THEN t.data->>'status'='completada' AND NOT t.data ? 'approvedIso' AND NOT t.data ? 'returnedIso'
        WHEN 'clean' THEN t.data->>'status'='completada' AND t.data ? 'approvedIso'
      END
  ) THEN RAISE EXCEPTION 'Room cleaning transition requires its task' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_cleaning_room_integrity() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cleaning_room_integrity BEFORE UPDATE ON public.hotel_room_operations
FOR EACH ROW EXECUTE FUNCTION public.suite_cleaning_room_integrity();

-- Keep one history table; actor is the verified caller, never a name supplied by the browser.
CREATE FUNCTION public.suite_operations_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE event_type text; o jsonb; n jsonb; prefix text;
BEGIN
  o=CASE WHEN TG_OP<>'INSERT' THEN OLD.data END; n=CASE WHEN TG_OP<>'DELETE' THEN NEW.data END;
  IF TG_OP='UPDATE' AND n=o THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='hotel_incidents' THEN
    event_type=CASE WHEN TG_OP='DELETE' THEN 'incident_deleted' WHEN TG_OP='INSERT' THEN 'incident_reported'
      WHEN n->>'status'='en_proceso' AND o->>'status'<>'en_proceso' THEN 'incident_start'
      WHEN n->>'status'='resuelta' AND o->>'status'<>'resuelta' THEN 'incident_resolved' ELSE 'incident_update' END;
  ELSE
    prefix=CASE COALESCE(n,o)->>'dept' WHEN 'housekeeping' THEN CASE WHEN COALESCE(n,o)->>'kind'='general' THEN 'task' ELSE 'cleaning' END WHEN 'mantenimiento' THEN 'maintenance' ELSE 'task' END;
    event_type=prefix||CASE
      WHEN TG_OP='DELETE' THEN '_deleted'
      WHEN TG_OP='INSERT' AND n->>'status'='en_proceso' THEN '_start'
      WHEN TG_OP='INSERT' THEN '_created'
      WHEN n->>'status'='en_proceso' AND o->>'status'<>'en_proceso' THEN '_start'
      WHEN n->>'status'='completada' AND o->>'status'<>'completada' THEN '_finish'
      WHEN n ? 'approvedIso' AND NOT o ? 'approvedIso' THEN '_approve'
      WHEN n ? 'returnedIso' AND NOT o ? 'returnedIso' THEN '_return'
      ELSE '_update' END;
  END IF;
  INSERT INTO public.audit_log(hotel_id,actor,entity,entity_key,action,before,after)
  VALUES(CASE WHEN TG_OP='DELETE' THEN OLD.hotel_id ELSE NEW.hotel_id END,auth.uid(),TG_TABLE_NAME,
         CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END,event_type,o,n);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.suite_operations_audit() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER operations_audit AFTER INSERT OR UPDATE OR DELETE ON public.hotel_tasks
FOR EACH ROW EXECUTE FUNCTION public.suite_operations_audit();
CREATE TRIGGER operations_audit AFTER INSERT OR UPDATE OR DELETE ON public.hotel_incidents
FOR EACH ROW EXECUTE FUNCTION public.suite_operations_audit();
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON public.audit_log FROM PUBLIC,anon,authenticated;
-- Owner and director already read everything (audit_read). Reception reads operations; each department only its own.
CREATE POLICY operations_audit_read ON public.audit_log FOR SELECT TO authenticated USING (
  entity IN ('hotel_tasks','hotel_incidents') AND public.suite_can_access(hotel_id,'tareas') AND (
    public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['reception']::public.hotel_role[])
    OR (entity='hotel_tasks' AND COALESCE(after,before)->>'dept'='housekeeping' AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['housekeeping']::public.hotel_role[]))
    OR ((entity='hotel_incidents' OR COALESCE(after,before)->>'dept'='mantenimiento') AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['maintenance']::public.hotel_role[]))
  )
);
CREATE INDEX audit_operations_history ON public.audit_log(hotel_id,entity,(after->>'room'),at DESC,id DESC)
WHERE entity IN ('hotel_tasks','hotel_incidents');

-- Same invoker authorization, bounds, hotel lock, row locks and CAS; final consistency check only.
CREATE OR REPLACE FUNCTION public.suite_apply_operations(_hotel uuid,_changes jsonb) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE c jsonb; table_name text; current_data jsonb; visible_data jsonb; affected int;
BEGIN
IF auth.uid() IS NULL OR NOT public.is_hotel_member(_hotel,auth.uid()) THEN RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
IF jsonb_typeof(_changes)<>'array' OR jsonb_array_length(_changes)>200 THEN RAISE EXCEPTION 'Invalid operation batch'; END IF;
PERFORM set_config('suite.operation_batch','on',true); PERFORM pg_advisory_xact_lock(hashtextextended(_hotel::text,0));
FOR c IN SELECT value FROM jsonb_array_elements(_changes) LOOP
IF COALESCE(c->>'entity','') NOT IN ('guests','reservations','tasks','incidents','room_operations') THEN RAISE EXCEPTION 'Unknown entity'; END IF; table_name='hotel_'||(c->>'entity');
EXECUTE format('SELECT data FROM public.%I WHERE hotel_id=$1 AND id=$2 FOR UPDATE',table_name) INTO current_data USING _hotel,c->>'id';
-- FOR UPDATE also applies UPDATE RLS: a readable, non-writable row is not a stale snapshot.
-- Keep SECURITY INVOKER and both policies; do not use a privileged existence probe.
IF current_data IS NULL THEN
  EXECUTE format('SELECT data FROM public.%I WHERE hotel_id=$1 AND id=$2',table_name) INTO visible_data USING _hotel,c->>'id';
  IF visible_data IS NOT NULL THEN RAISE EXCEPTION 'Operation not permitted' USING ERRCODE='42501'; END IF;
END IF;
IF current_data IS DISTINCT FROM NULLIF(c->'before','null'::jsonb) THEN RAISE EXCEPTION 'Another user changed this record; reload and retry' USING ERRCODE='40001'; END IF;
IF c->'after' IS NULL OR c->'after'='null'::jsonb THEN EXECUTE format('DELETE FROM public.%I WHERE hotel_id=$1 AND id=$2',table_name) USING _hotel,c->>'id';
ELSIF current_data IS NULL THEN EXECUTE format('INSERT INTO public.%I(hotel_id,id,data) VALUES($1,$2,$3)',table_name) USING _hotel,c->>'id',c->'after';
ELSE EXECUTE format('UPDATE public.%I SET data=$3 WHERE hotel_id=$1 AND id=$2',table_name) USING _hotel,c->>'id',c->'after'; END IF;
GET DIAGNOSTICS affected=ROW_COUNT; IF affected<>1 THEN RAISE EXCEPTION 'Operation not permitted' USING ERRCODE='42501'; END IF;
END LOOP;
-- Validate final persisted task + room together, never an intermediate batch state.
FOR c IN SELECT value FROM jsonb_array_elements(_changes)
WHERE value->>'entity'='tasks' AND value->'after'->>'dept'='housekeeping' AND COALESCE(value->'after'->>'kind','')<>'general'
AND (value->'before' IS NULL OR value->'before'='null'::jsonb OR
     (value->'after'->'status',value->'after'->'startedIso',value->'after'->'endedIso',value->'after'->'approvedIso',value->'after'->'returnedIso') IS DISTINCT FROM
     (value->'before'->'status',value->'before'->'startedIso',value->'before'->'endedIso',value->'before'->'approvedIso',value->'before'->'returnedIso')) LOOP
  current_data=c->'after';
  IF current_data->>'status' IN ('en_proceso','completada') AND NOT EXISTS (
    SELECT 1 FROM public.hotel_room_operations r WHERE r.hotel_id=_hotel AND r.id=current_data->>'room'
      AND r.data->>'hk'=CASE WHEN current_data->>'status'='en_proceso' THEN 'cleaning'
        WHEN current_data ? 'approvedIso' THEN 'clean' WHEN current_data ? 'returnedIso' THEN 'dirty' ELSE 'inspect' END
  ) THEN RAISE EXCEPTION 'Save cleaning task and room together' USING ERRCODE='23514'; END IF;
END LOOP;
-- An incident and its maintenance task always agree: same room, linked both ways, same phase.
FOR c IN SELECT value FROM jsonb_array_elements(_changes)
WHERE value->>'entity' IN ('tasks','incidents') AND COALESCE(value->'after','null'::jsonb)<>'null'::jsonb
AND value->'after'->'status' IS DISTINCT FROM value->'before'->'status'
AND (value->>'entity'='incidents' OR (value->'after'->>'dept'='mantenimiento' AND COALESCE(value->'after'->>'incidentId','')<>'')) LOOP
  current_data=c->'after';
  IF current_data->>'status'<>'bloqueada' AND NOT EXISTS (
    SELECT 1 FROM public.hotel_tasks t JOIN public.hotel_incidents i ON i.hotel_id=t.hotel_id AND i.id=t.data->>'incidentId' AND i.data->>'taskId'=t.id
    WHERE t.hotel_id=_hotel AND t.data->>'room'=i.data->>'room' AND t.data->>'dept'='mantenimiento'
      AND CASE WHEN c->>'entity'='tasks' THEN t.id ELSE i.id END=c->>'id'
      AND i.data->>'status'=CASE t.data->>'status' WHEN 'en_proceso' THEN 'en_proceso' WHEN 'completada' THEN 'resuelta' ELSE 'abierta' END
  ) THEN RAISE EXCEPTION 'Save incident and maintenance task together' USING ERRCODE='23514'; END IF;
END LOOP; END $$;

-- Identity fields are validated by the new trigger below, not trusted from the browser.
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

-- No new role: owner/director/reception are the existing authorized reviewers.
-- Verified audit identity, not an editable display name, separates execution and review.
CREATE FUNCTION public.suite_task_identity_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE executor uuid; target public.hotel_members; review_changed boolean;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  IF NOT public.suite_can_access(NEW.hotel_id,'tareas') THEN RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501'; END IF;
  IF TG_OP='UPDATE' AND (NEW.data->'kind',NEW.data->'dept') IS DISTINCT FROM (OLD.data->'kind',OLD.data->'dept') THEN
    RAISE EXCEPTION 'Task kind and department are immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.data->>'kind'='general' AND NOT (
    public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]) OR
    (NEW.data->>'dept'<>'mantenimiento' AND public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['reception']::public.hotel_role[])) OR
    (NEW.data->>'dept'='housekeeping' AND public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['housekeeping']::public.hotel_role[])) OR
    (NEW.data->>'dept'='mantenimiento' AND public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['maintenance']::public.hotel_role[]))) THEN
    RAISE EXCEPTION 'Free task department not permitted' USING ERRCODE='42501';
  END IF;
  IF NEW.data->>'kind'='general' AND NEW.data ?| ARRAY['startedIso','endedIso','cleanedBy','cleanedByUserId','approvedIso','returnedIso','approvedBy','returnedBy'] THEN
    RAISE EXCEPTION 'Free tasks cannot carry cleaning review fields' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' AND NEW.data->>'kind'='general' AND (
      COALESCE(trim(NEW.data->>'title'),'')='' OR NEW.data->>'status'<>'pendiente' OR
      COALESCE(NEW.data->>'taskDate','') !~ '^\d{4}-\d{2}-\d{2}$' OR
      COALESCE(NEW.data->>'deadline','') !~ '^([01]\d|2[0-3]):[0-5]\d$' OR
      COALESCE(NEW.data->>'priority','') NOT IN ('baja','media','alta')) THEN
    RAISE EXCEPTION 'Invalid free task' USING ERRCODE='23514';
  END IF;
  IF NEW.data->>'kind'='general' THEN PERFORM (NEW.data->>'taskDate')::date; END IF;
  IF TG_OP='INSERT' OR (NEW.data->'assigneeId',NEW.data->'assignee') IS DISTINCT FROM (OLD.data->'assigneeId',OLD.data->'assignee') THEN
    IF COALESCE(NEW.data->>'assigneeId','')<>'' THEN
      SELECT * INTO target FROM public.hotel_members WHERE hotel_id=NEW.hotel_id AND user_id=(NEW.data->>'assigneeId')::uuid AND active;
      IF target.user_id IS NULL OR (target.modules IS NOT NULL AND NOT 'tareas'=ANY(target.modules)) OR
        NOT (target.role IN ('owner','director') OR (target.role='housekeeping' AND NEW.data->>'dept'='housekeeping') OR
          (target.role='maintenance' AND NEW.data->>'dept'='mantenimiento') OR (target.role='reception' AND NEW.data->>'dept' IN ('recepcion','housekeeping','revenue'))) OR
        NEW.data->>'assignee' IS DISTINCT FROM COALESCE(NULLIF(target.full_name,''),target.email) THEN
        RAISE EXCEPTION 'Assignee not authorized for this hotel and department' USING ERRCODE='42501';
      END IF;
      IF NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) AND target.user_id<>auth.uid() THEN
        RAISE EXCEPTION 'Staff can assign only themselves' USING ERRCODE='42501';
      END IF;
    ELSIF COALESCE(NEW.data->>'assignee','')<>'' THEN
      -- Preserve untouched legacy labels. A changed/new label without an identity can only
      -- be the caller taking their own operational task, never a fabricated colleague.
      IF NEW.data->>'kind'='general' OR NOT EXISTS (
        SELECT 1 FROM public.hotel_members m LEFT JOIN public.profiles p ON p.id=m.user_id
        WHERE m.hotel_id=NEW.hotel_id AND m.active AND
          (m.user_id=auth.uid() OR public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]))
          AND (m.role IN ('owner','director') OR (m.role='housekeeping' AND NEW.data->>'dept'='housekeeping') OR
            (m.role='maintenance' AND NEW.data->>'dept'='mantenimiento') OR (m.role='reception' AND NEW.data->>'dept' IN ('recepcion','housekeeping','revenue')))
          AND (m.modules IS NULL OR 'tareas'=ANY(m.modules))
          AND NEW.data->>'assignee'=COALESCE(NULLIF(m.full_name,''),NULLIF(p.display_name,''),NULLIF(m.email,''),auth.uid()::text)
      ) THEN RAISE EXCEPTION 'Task requires a verified assignee or the caller taking it' USING ERRCODE='42501'; END IF;
    END IF;
  END IF;
  IF NEW.data->>'dept'='housekeeping' AND COALESCE(NEW.data->>'kind','')<>'general' THEN
    IF TG_OP='UPDATE' AND OLD.data->>'status' IN ('en_proceso','completada') AND NEW.data->'cleanedByUserId' IS DISTINCT FROM OLD.data->'cleanedByUserId' THEN
      RAISE EXCEPTION 'Cleaning executor is immutable' USING ERRCODE='23514';
    END IF;
    IF NEW.data->>'status'='en_proceso' AND (TG_OP='INSERT' OR OLD.data->>'status' IS DISTINCT FROM 'en_proceso') AND
      NEW.data ? 'cleanedByUserId' AND NEW.data->>'cleanedByUserId' IS DISTINCT FROM auth.uid()::text THEN
      RAISE EXCEPTION 'Cleaning executor must be the caller' USING ERRCODE='42501';
    END IF;
    review_changed=(NEW.data ? 'approvedIso' OR NEW.data ? 'returnedIso') AND
      (TG_OP='INSERT' OR (NEW.data->'approvedIso',NEW.data->'returnedIso') IS DISTINCT FROM (OLD.data->'approvedIso',OLD.data->'returnedIso'));
    IF review_changed THEN
      IF NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) THEN
        RAISE EXCEPTION 'Only an authorized reviewer can review cleaning' USING ERRCODE='42501';
      END IF;
      SELECT actor INTO executor FROM public.audit_log WHERE hotel_id=NEW.hotel_id AND entity='hotel_tasks' AND entity_key=NEW.id AND action='cleaning_start' ORDER BY id DESC LIMIT 1;
      IF executor IS NULL OR executor=auth.uid() OR OLD.data->>'cleanedByUserId'=auth.uid()::text THEN
        RAISE EXCEPTION 'Reviewer must differ from the verified cleaning executor' USING ERRCODE='42501';
      END IF;
      IF (NEW.data ? 'approvedByUserId' AND NEW.data->>'approvedByUserId' IS DISTINCT FROM auth.uid()::text) OR
         (NEW.data ? 'returnedByUserId' AND NEW.data->>'returnedByUserId' IS DISTINCT FROM auth.uid()::text) OR
         (NEW.data ? 'approvedIso' AND COALESCE(NEW.data->>'approvedBy','')='') OR
         (NEW.data ? 'returnedIso' AND COALESCE(NEW.data->>'returnedBy','')='') THEN
        RAISE EXCEPTION 'Verified reviewer required' USING ERRCODE='42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_task_identity_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER task_identity_guard BEFORE INSERT OR UPDATE ON public.hotel_tasks
FOR EACH ROW EXECUTE FUNCTION public.suite_task_identity_guard();

-- DRAFT ONLY: tested in disposable PostgreSQL; NOT authorized for production application.
-- Scope: private application tables. No function, RLS, auth, storage or service_role changes.
-- Preconditions must abort the transaction if anonymous policies appear later.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public'
      AND (roles && ARRAY['anon','public']::name[])
  ) THEN
    RAISE EXCEPTION 'Review anonymous policies before revoking table privileges';
  END IF;
END $$;

REVOKE ALL PRIVILEGES ON TABLE
  public.audit_log, public.company_worlds, public.hotel_budgets,
  public.hotel_floors, public.hotel_guests, public.hotel_incidents,
  public.hotel_invites, public.hotel_members, public.hotel_reservations,
  public.hotel_room_operations, public.hotel_rooms, public.hotel_tasks,
  public.hotels, public.profiles, public.suite_api_events,
  public.suite_api_integrations, public.suite_api_mappings,
  public.suite_api_rate_buckets, public.suite_launch_admins,
  public.suite_launch_events, public.suite_plans,
  public.suite_subscription_events, public.suite_subscriptions,
  public.user_roles
FROM anon;

-- Inherited PUBLIC grants must not silently defeat this change.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r'
      AND (has_table_privilege('anon', c.oid, 'SELECT')
        OR has_table_privilege('anon', c.oid, 'INSERT')
        OR has_table_privilege('anon', c.oid, 'UPDATE')
        OR has_table_privilege('anon', c.oid, 'DELETE')
        OR has_table_privilege('anon', c.oid, 'TRUNCATE')
        OR has_table_privilege('anon', c.oid, 'REFERENCES')
        OR has_table_privilege('anon', c.oid, 'TRIGGER'))
  ) THEN
    RAISE EXCEPTION 'Anonymous effective privileges remain; review inherited or new-table grants';
  END IF;
END $$;
COMMIT;
