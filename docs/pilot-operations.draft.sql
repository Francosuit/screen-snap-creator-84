-- 1. el personal de limpieza y mantenimiento puede guardar el ciclo completo de una tarea.
-- Motivo: la app registra el cronómetro (startedIso, endedIso, durationSec, cleanedBy) y la revisión
-- (approvedBy/Iso, returnedBy/Iso, returnReason), pero el guardián solo dejaba cambiar status, startedAt,
-- endedAt y assignee, así que empezar o terminar una limpieza con rol housekeeping se rechazaba (42501).
-- Solo reemplaza la función; no toca filas. Reversión: volver a crear la función de 0010.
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
IF TG_TABLE_NAME='hotel_tasks' AND (NEW.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','endedAt','assignee','startedIso','endedIso','durationSec','cleanedBy','approvedBy','approvedIso','returnedBy','returnedIso','returnReason']) THEN RAISE EXCEPTION 'Task fields restricted' USING ERRCODE='42501'; END IF;
IF TG_TABLE_NAME='hotel_room_operations' AND NEW.data->'oos' IS DISTINCT FROM OLD.data->'oos' THEN RAISE EXCEPTION 'Only reception or management can block rooms' USING ERRCODE='42501'; END IF; END IF;
IF auth.uid() IS NOT NULL AND TG_OP='UPDATE' AND TG_TABLE_NAME='hotel_incidents' AND NOT public.has_hotel_role(NEW.hotel_id,auth.uid(),ARRAY['owner','director']::public.hotel_role[]) AND (NEW.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) IS DISTINCT FROM (OLD.data-ARRAY['status','startedAt','arrivedAt','resolvedAt']) THEN RAISE EXCEPTION 'Incident fields restricted' USING ERRCODE='42501'; END IF;
NEW.version=CASE WHEN TG_OP='UPDATE' THEN OLD.version+1 ELSE 1 END; NEW.updated_by=auth.uid(); NEW.updated_at=now(); RETURN NEW;
END $$;

-- 2. Limpieza puede crear tareas de limpieza (empezar sin tarea asignada, devolver una revisión) y cualquier
--    miembro con acceso a Tareas puede crear la tarea de mantenimiento que acompaña a la incidencia que reporta.
ALTER POLICY operational_insert ON public.hotel_tasks WITH CHECK (
  (public.has_hotel_role(hotel_id, auth.uid(), ARRAY['owner','director','reception']::public.hotel_role[]) AND public.suite_can_access(hotel_id,'tareas'))
  OR (data->>'dept'='mantenimiento' AND public.has_hotel_role(hotel_id, auth.uid(), ARRAY['maintenance']::public.hotel_role[]) AND public.suite_can_access(hotel_id,'tareas'))
  OR (data->>'dept'='housekeeping' AND public.has_hotel_role(hotel_id, auth.uid(), ARRAY['housekeeping']::public.hotel_role[]) AND public.suite_can_access(hotel_id,'tareas'))
  OR (data->>'dept'='mantenimiento' AND data->>'status'='pendiente' AND COALESCE(data->>'incidentId','')<>'' AND public.is_hotel_member(hotel_id, auth.uid()) AND public.suite_can_access(hotel_id,'tareas')));

-- 3. Mensajes internos disponibles para todos los puestos (dirección puede retirarlo por persona).
CREATE OR REPLACE FUNCTION public.suite_role_modules(_role public.hotel_role) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO 'public' AS $$
  SELECT CASE _role
    WHEN 'owner' THEN ARRAY['dashboard','hotel','reservas','habitaciones','control','personal','tareas','huespedes','mensajes','integraciones','configuracion']
    WHEN 'director' THEN ARRAY['dashboard','hotel','reservas','habitaciones','control','personal','tareas','huespedes','mensajes','integraciones','configuracion']
    WHEN 'reception' THEN ARRAY['hotel','reservas','habitaciones','huespedes','mensajes','tareas']
    WHEN 'housekeeping' THEN ARRAY['hotel','habitaciones','tareas','mensajes']
    WHEN 'maintenance' THEN ARRAY['hotel','habitaciones','tareas','mensajes']
    WHEN 'revenue' THEN ARRAY['dashboard','reservas','habitaciones','control','mensajes']
  END
$$;

-- 4. Mensajes entre departamentos: guardados, inmutables, visibles solo para el hotel y el departamento destinatario.
CREATE TABLE public.hotel_messages(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  author_id uuid NOT NULL,
  author_name text NOT NULL DEFAULT '',
  author_role public.hotel_role NOT NULL DEFAULT 'reception',
  to_role public.hotel_role CHECK (to_role IS NULL OR to_role <> 'owner'),
  room text,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX hotel_messages_hotel_created_idx ON public.hotel_messages(hotel_id, created_at DESC);
GRANT SELECT, INSERT ON public.hotel_messages TO authenticated;
-- Default platform grants otherwise leave UPDATE/DELETE available (RLS filters to zero rows).
-- Explicitly enforce the immutable-message contract without altering any policy.
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.hotel_messages FROM authenticated;
GRANT ALL ON public.hotel_messages TO service_role;
ALTER TABLE public.hotel_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY messages_read ON public.hotel_messages FOR SELECT TO authenticated USING (
  public.suite_can_access(hotel_id,'mensajes') AND (to_role IS NULL OR author_id=(select auth.uid())
    OR public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['owner','director',to_role]::public.hotel_role[])));
CREATE POLICY messages_send ON public.hotel_messages FOR INSERT TO authenticated WITH CHECK (
  author_id=(select auth.uid()) AND public.suite_can_access(hotel_id,'mensajes'));

CREATE OR REPLACE FUNCTION public.suite_message_stamp() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to send messages' USING ERRCODE='42501'; END IF;
  NEW.author_id := auth.uid(); NEW.created_at := now(); NEW.body := btrim(NEW.body); NEW.room := NULLIF(btrim(COALESCE(NEW.room,'')),'');
  IF NEW.room IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hotel_rooms r WHERE r.hotel_id=NEW.hotel_id AND r.number=NEW.room AND NOT r.archived) THEN RAISE EXCEPTION 'Room not found'; END IF;
  SELECT role, full_name INTO m FROM public.hotel_members WHERE hotel_id=NEW.hotel_id AND user_id=auth.uid() AND active;
  IF EXISTS (SELECT 1 FROM public.hotels h WHERE h.id=NEW.hotel_id AND h.org_owner=auth.uid()) THEN NEW.author_role := 'owner';
  ELSIF m.role IS NOT NULL THEN NEW.author_role := m.role;
  ELSE RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
  NEW.author_name := COALESCE(NULLIF(btrim(COALESCE(m.full_name,'')),''), NULLIF(btrim((SELECT display_name FROM public.profiles WHERE id=auth.uid())),''), '');
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.suite_message_stamp() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER messages_stamp BEFORE INSERT ON public.hotel_messages FOR EACH ROW EXECUTE FUNCTION public.suite_message_stamp();

CREATE TABLE public.hotel_message_reads(
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  user_id uuid NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hotel_id, user_id));
CREATE INDEX hotel_message_reads_user_idx ON public.hotel_message_reads(user_id);
GRANT SELECT, INSERT, UPDATE ON public.hotel_message_reads TO authenticated;
GRANT ALL ON public.hotel_message_reads TO service_role;
ALTER TABLE public.hotel_message_reads ENABLE ROW LEVEL SECURITY;
CREATE POLICY reads_own_select ON public.hotel_message_reads FOR SELECT TO authenticated USING (user_id=(select auth.uid()));
CREATE POLICY reads_own_insert ON public.hotel_message_reads FOR INSERT TO authenticated WITH CHECK (user_id=(select auth.uid()) AND public.is_hotel_member(hotel_id,(select auth.uid())));
CREATE POLICY reads_own_update ON public.hotel_message_reads FOR UPDATE TO authenticated USING (user_id=(select auth.uid())) WITH CHECK (user_id=(select auth.uid()) AND public.is_hotel_member(hotel_id,(select auth.uid())));
