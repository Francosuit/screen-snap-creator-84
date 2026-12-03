CREATE TABLE public.suite_subscriptions (
  organization_id uuid PRIMARY KEY,
  plan_key text NOT NULL CHECK (plan_key IN ('starter','professional','enterprise')),
  status text NOT NULL CHECK (status IN ('trialing','active','pending_payment','past_due','suspended','canceled','expired')),
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.suite_subscriptions TO authenticated;
GRANT ALL ON public.suite_subscriptions TO service_role;
ALTER TABLE public.suite_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owners read own subscription" ON public.suite_subscriptions FOR SELECT TO authenticated
  USING (organization_id = (select auth.uid()));

CREATE TABLE public.suite_subscription_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  from_plan text, to_plan text,
  from_status text, to_status text,
  actor uuid,
  reason text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suite_subscription_events_org_at_idx ON public.suite_subscription_events (organization_id, at DESC);
GRANT SELECT ON public.suite_subscription_events TO authenticated;
GRANT ALL ON public.suite_subscription_events TO service_role;
ALTER TABLE public.suite_subscription_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owners read own subscription history" ON public.suite_subscription_events FOR SELECT TO authenticated
  USING (organization_id = (select auth.uid()));

CREATE OR REPLACE FUNCTION public.suite_log_subscription() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.plan_key = OLD.plan_key AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  NEW.updated_at := now();
  INSERT INTO public.suite_subscription_events (organization_id, from_plan, to_plan, from_status, to_status, actor)
  VALUES (NEW.organization_id, CASE WHEN TG_OP='UPDATE' THEN OLD.plan_key END, NEW.plan_key,
          CASE WHEN TG_OP='UPDATE' THEN OLD.status END, NEW.status, auth.uid());
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.suite_log_subscription() FROM public, anon, authenticated;
CREATE TRIGGER suite_subscription_history BEFORE INSERT OR UPDATE ON public.suite_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.suite_log_subscription();