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