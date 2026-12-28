-- DRAFT, not applied: internal messages between departments. Independent of 0024 (operations permissions).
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
