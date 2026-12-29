-- P0.4 isolated only. Uses EXISTING catalog caps; no new plan, price, trial or self-service rule.
-- Plan limits enforced by the database (hotels, rooms, users), whatever path writes the row:
-- Mi mundo saves, room/member inserts, invitation acceptance or a direct API call.
-- Additive: no column or row is changed. An organization WITHOUT a subscription keeps unlimited
-- legacy access, so nothing changes for existing hotels until a plan is assigned.
CREATE FUNCTION public.suite_plan_usage(_organization uuid) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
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


-- Acquire the organization lock BEFORE the counting row is inserted/restored.
-- Usage is VOLATILE so its read after waiting sees the latest committed slots.
CREATE FUNCTION public.suite_plan_capacity_lock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid;
BEGIN
 IF TG_TABLE_NAME='hotels' THEN org=NEW.org_owner;
 ELSE SELECT org_owner INTO org FROM public.hotels WHERE id=NEW.hotel_id; END IF;
 IF org IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(org::text,2112)); END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_plan_capacity_lock() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER plan_capacity_lock BEFORE INSERT OR UPDATE OF archived ON public.hotels FOR EACH ROW EXECUTE FUNCTION public.suite_plan_capacity_lock();
CREATE TRIGGER plan_capacity_lock BEFORE INSERT OR UPDATE OF archived ON public.hotel_rooms FOR EACH ROW EXECUTE FUNCTION public.suite_plan_capacity_lock();
CREATE TRIGGER plan_capacity_lock BEFORE INSERT OR UPDATE OF active ON public.hotel_members FOR EACH ROW EXECUTE FUNCTION public.suite_plan_capacity_lock();
