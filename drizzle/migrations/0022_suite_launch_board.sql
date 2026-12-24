CREATE TABLE public.suite_launch_admins(
  user_id uuid PRIMARY KEY,
  added_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.suite_launch_admins TO authenticated;
GRANT ALL ON public.suite_launch_admins TO service_role;
ALTER TABLE public.suite_launch_admins ENABLE ROW LEVEL SECURITY;
CREATE POLICY launch_admins_self ON public.suite_launch_admins FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
INSERT INTO public.suite_launch_admins(user_id) VALUES
  ('d0468515-a3f1-4750-b232-626b19db6e2c'),
  ('3bb2396f-77b9-4263-bc2d-6d3899511546'),
  ('3b0d1b24-f27b-484d-9119-f304798e21d4');

CREATE TABLE public.suite_launch_events(
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_key text NOT NULL CHECK (item_key ~ '^[a-z0-9-]{3,60}$'),
  kind text NOT NULL CHECK (kind IN ('status','test','note','block','unblock')),
  status text CHECK (status IN ('green','yellow','red')),
  passed boolean,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 3 AND 2000),
  next_action text CHECK (next_action IS NULL OR length(next_action) <= 500),
  actor uuid NOT NULL,
  actor_name text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'status') = (status IS NOT NULL)),
  CHECK ((kind = 'test') = (passed IS NOT NULL)));
CREATE INDEX suite_launch_events_item_idx ON public.suite_launch_events(item_key, id DESC);
GRANT SELECT, INSERT ON public.suite_launch_events TO authenticated;
GRANT ALL ON public.suite_launch_events TO service_role;
ALTER TABLE public.suite_launch_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY launch_events_read ON public.suite_launch_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.suite_launch_admins a WHERE a.user_id = (select auth.uid())));
CREATE POLICY launch_events_add ON public.suite_launch_events FOR INSERT TO authenticated
  WITH CHECK (actor = (select auth.uid()) AND EXISTS (SELECT 1 FROM public.suite_launch_admins a WHERE a.user_id = (select auth.uid())));

CREATE FUNCTION public.suite_launch_stamp() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.actor := auth.uid();
    NEW.actor_name := COALESCE((SELECT NULLIF(btrim(display_name),'') FROM public.profiles WHERE id = auth.uid()), '');
  END IF;
  NEW.at := now();
  NEW.body := btrim(NEW.body);
  NEW.next_action := NULLIF(btrim(COALESCE(NEW.next_action,'')),'');
  IF NEW.kind = 'status' AND NEW.status = 'green' AND NOT EXISTS (
    SELECT 1 FROM public.suite_launch_events e WHERE e.item_key = NEW.item_key AND e.kind = 'test' AND e.passed) THEN
    RAISE EXCEPTION 'green_needs_passed_test' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.suite_launch_stamp() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER launch_stamp BEFORE INSERT ON public.suite_launch_events FOR EACH ROW EXECUTE FUNCTION public.suite_launch_stamp();