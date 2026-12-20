-- Plan limits enforced by the database (hotels, rooms, users), whatever path writes the row:
-- Mi mundo saves, room/member inserts, invitation acceptance or a direct API call.
-- Additive: no column or row is changed. An organization WITHOUT a subscription keeps unlimited
-- legacy access, so nothing changes for existing hotels until a plan is assigned.
CREATE FUNCTION public.suite_plan_usage(_organization uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH hotel_ids AS (SELECT id FROM public.hotels WHERE org_owner = _organization AND NOT archived),
  people AS (
    SELECT _organization AS user_id WHERE EXISTS (SELECT 1 FROM hotel_ids)
    UNION
    SELECT m.user_id FROM public.hotel_members m JOIN hotel_ids h ON h.id = m.hotel_id WHERE m.active
  )
  SELECT jsonb_build_object(
    'hotels', (SELECT count(*) FROM hotel_ids),
    'rooms', (SELECT count(*) FROM public.hotel_rooms r JOIN hotel_ids h ON h.id = r.hotel_id WHERE NOT r.archived),
    'users', (SELECT count(*) FROM people));
$$;
REVOKE ALL ON FUNCTION public.suite_plan_usage(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suite_plan_usage(uuid) TO service_role;

CREATE FUNCTION public.suite_enforce_plan_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE org uuid; kinds text[]; kind text; cap integer; used jsonb; p record;
BEGIN
  -- Only a row that starts counting can exceed a limit: a new active one, or one brought back.
  IF TG_TABLE_NAME = 'hotels' THEN
    IF NEW.archived OR (TG_OP = 'UPDATE' AND NOT OLD.archived) THEN RETURN NULL; END IF;
    org := NEW.org_owner; kinds := ARRAY['hotels','rooms','users'];
  ELSIF TG_TABLE_NAME = 'hotel_rooms' THEN
    IF NEW.archived OR (TG_OP = 'UPDATE' AND NOT OLD.archived) THEN RETURN NULL; END IF;
    SELECT org_owner INTO org FROM public.hotels WHERE id = NEW.hotel_id; kinds := ARRAY['rooms'];
  ELSE
    IF NOT NEW.active OR (TG_OP = 'UPDATE' AND OLD.active) THEN RETURN NULL; END IF;
    SELECT org_owner INTO org FROM public.hotels WHERE id = NEW.hotel_id; kinds := ARRAY['users'];
  END IF;
  IF org IS NULL THEN RETURN NULL; END IF;
  SELECT pl.max_hotels, pl.max_rooms, pl.max_users INTO p
    FROM public.suite_subscriptions s JOIN public.suite_plans pl ON pl.key = s.plan_key WHERE s.organization_id = org;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- One organization at a time, so two simultaneous saves cannot both take the last free place.
  PERFORM pg_advisory_xact_lock(hashtextextended(org::text, 2112));
  used := public.suite_plan_usage(org);
  FOREACH kind IN ARRAY kinds LOOP
    cap := CASE kind WHEN 'hotels' THEN p.max_hotels WHEN 'rooms' THEN p.max_rooms ELSE p.max_users END;
    IF cap IS NOT NULL AND (used->>kind)::int > cap THEN
      RAISE EXCEPTION 'plan_limit_%', kind USING ERRCODE = 'P0001', DETAIL = format('%s de %s', used->>kind, cap);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.suite_enforce_plan_limit() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER suite_plan_limit_hotels AFTER INSERT OR UPDATE OF archived ON public.hotels FOR EACH ROW EXECUTE FUNCTION public.suite_enforce_plan_limit();
CREATE TRIGGER suite_plan_limit_rooms AFTER INSERT OR UPDATE OF archived ON public.hotel_rooms FOR EACH ROW EXECUTE FUNCTION public.suite_enforce_plan_limit();
CREATE TRIGGER suite_plan_limit_members AFTER INSERT OR UPDATE OF active ON public.hotel_members FOR EACH ROW EXECUTE FUNCTION public.suite_enforce_plan_limit();

-- Commercial terms that live in the catalog, editable without code.
ALTER TABLE public.suite_plans ADD COLUMN trial_days integer NOT NULL DEFAULT 30 CHECK (trial_days >= 0);
ALTER TABLE public.suite_plans ADD COLUMN self_service boolean NOT NULL DEFAULT true;
UPDATE public.suite_plans SET self_service = false WHERE key = 'enterprise';

-- The catalog foreign key is the only rule for which plan a subscription may hold.
ALTER TABLE public.suite_subscriptions DROP CONSTRAINT suite_subscriptions_plan_key_check;

INSERT INTO public.suite_plans (key, name, description, price_monthly_cents, price_yearly_cents, currency, max_hotels, max_rooms, max_users,
  api_requests_per_minute, modules, integrations, features, active, display_order, commercial_terms, included_hotels)
SELECT 'business', 'Business', 'Para hoteles con mayores necesidades operativas.', NULL, NULL, currency, 10, 400, 100,
  300, modules, integrations, features, true, 25,
  'Precios y suplementos por hotel adicional pendientes de definir. Hotel en Vivo incluido en cada hotel. Integraciones sujetas a disponibilidad y conexión verificada.', 1
FROM public.suite_plans WHERE key = 'professional';

-- What the signed-in owner sees: own subscription and current usage.
CREATE FUNCTION public.suite_my_plan() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'usage', public.suite_plan_usage((select auth.uid())),
    'subscription', (SELECT jsonb_build_object('plan_key', s.plan_key, 'status', s.status, 'trial_ends_at', s.trial_ends_at, 'current_period_end', s.current_period_end)
      FROM public.suite_subscriptions s WHERE s.organization_id = (select auth.uid())));
$$;

-- Choose a first plan (starts the trial once) or change plan. Only for the caller's own organization;
-- refused when current usage does not fit the target plan. History is written by the existing trigger.
CREATE FUNCTION public.suite_choose_plan(_plan text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE org uuid := auth.uid(); p public.suite_plans; s public.suite_subscriptions; used jsonb;
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(org::text, 2112));
  SELECT * INTO p FROM public.suite_plans WHERE key = _plan AND active AND self_service;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  used := public.suite_plan_usage(org);
  IF p.max_hotels IS NOT NULL AND (used->>'hotels')::int > p.max_hotels THEN RAISE EXCEPTION 'plan_limit_hotels'; END IF;
  IF p.max_rooms IS NOT NULL AND (used->>'rooms')::int > p.max_rooms THEN RAISE EXCEPTION 'plan_limit_rooms'; END IF;
  IF p.max_users IS NOT NULL AND (used->>'users')::int > p.max_users THEN RAISE EXCEPTION 'plan_limit_users'; END IF;
  SELECT * INTO s FROM public.suite_subscriptions WHERE organization_id = org FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.suite_subscriptions (organization_id, plan_key, status, trial_ends_at)
    VALUES (org, _plan, CASE WHEN p.trial_days > 0 THEN 'trialing' ELSE 'pending_payment' END,
            CASE WHEN p.trial_days > 0 THEN now() + make_interval(days => p.trial_days) END);
  ELSIF s.status IN ('trialing','active','pending_payment','past_due') THEN
    UPDATE public.suite_subscriptions SET plan_key = _plan WHERE organization_id = org;
  ELSE
    RAISE EXCEPTION 'subscription_not_operational';
  END IF;
  RETURN public.suite_my_plan();
END $$;

CREATE FUNCTION public.suite_cancel_plan() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE org uuid := auth.uid();
BEGIN
  IF org IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501'; END IF;
  UPDATE public.suite_subscriptions SET status = 'canceled'
   WHERE organization_id = org AND status IN ('trialing','active','pending_payment','past_due');
  IF NOT FOUND THEN RAISE EXCEPTION 'subscription_not_operational'; END IF;
  RETURN public.suite_my_plan();
END $$;

REVOKE ALL ON FUNCTION public.suite_my_plan(), public.suite_choose_plan(text), public.suite_cancel_plan() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suite_my_plan(), public.suite_choose_plan(text), public.suite_cancel_plan() TO authenticated;
