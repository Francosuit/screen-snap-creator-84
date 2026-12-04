CREATE TABLE public.suite_plans (
  key text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,63}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  price_monthly_cents integer CHECK (price_monthly_cents >= 0),
  price_yearly_cents integer CHECK (price_yearly_cents >= 0),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  max_hotels integer CHECK (max_hotels >= 1),
  max_rooms integer CHECK (max_rooms >= 1),
  max_users integer CHECK (max_users >= 1),
  api_requests_per_minute integer CHECK (api_requests_per_minute >= 1),
  modules text[] NOT NULL CHECK (modules @> ARRAY['hotel']::text[] AND modules <@ ARRAY['dashboard','hotel','reservas','habitaciones','control','personal','tareas','huespedes','mensajes','integraciones','configuracion']::text[]),
  integrations text[] NOT NULL DEFAULT '{}',
  features text[] NOT NULL DEFAULT '{}',
  active boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  commercial_terms text NOT NULL DEFAULT '',
  included_hotels integer NOT NULL DEFAULT 1 CHECK (included_hotels >= 1 AND (max_hotels IS NULL OR included_hotels <= max_hotels)),
  additional_hotel_price_monthly_cents integer CHECK (additional_hotel_price_monthly_cents >= 0),
  additional_hotel_price_yearly_cents integer CHECK (additional_hotel_price_yearly_cents >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.suite_plans TO authenticated;
GRANT ALL ON public.suite_plans TO service_role;
ALTER TABLE public.suite_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users read commercial catalog" ON public.suite_plans FOR SELECT TO authenticated USING (true);
CREATE INDEX suite_plans_display_order_idx ON public.suite_plans (display_order, key);
COMMENT ON COLUMN public.suite_plans.integrations IS 'Commercial eligibility only; does not establish provider availability or connectivity.';
COMMENT ON COLUMN public.suite_plans.included_hotels IS 'Included hotels; each additional hotel uses the same plan modules, including essential Hotel en Vivo. Null supplement prices mean not yet negotiated.';

INSERT INTO public.suite_plans (key,name,description,max_hotels,max_rooms,max_users,api_requests_per_minute,modules,integrations,features,display_order,commercial_terms) VALUES
('starter','Starter','PMS esencial para un hotel.',1,20,5,30,ARRAY['dashboard','hotel','reservas','habitaciones','tareas','huespedes','personal','configuracion'],'{}','{}',10,'Precios pendientes de definir. Hotel en Vivo incluido.'),
('professional','Professional','Operación ampliada, Revenue e integraciones según disponibilidad real.',3,120,25,120,ARRAY['dashboard','hotel','reservas','habitaciones','tareas','huespedes','personal','configuracion','control','mensajes','integraciones'],ARRAY['suite_api','quendoo'],ARRAY['revenue'],20,'Precios y suplementos por hotel adicional pendientes de definir. Hotel en Vivo incluido en cada hotel. Integraciones sujetas a disponibilidad y conexión verificada.'),
('enterprise','Enterprise','Condiciones y capacidades negociadas.',NULL,NULL,NULL,600,ARRAY['dashboard','hotel','reservas','habitaciones','tareas','huespedes','personal','configuracion','control','mensajes','integraciones'],ARRAY['suite_api','quendoo','channex','mews'],ARRAY['revenue','priority_support'],30,'Condiciones, precios y suplementos por hotel adicional negociados. Hotel en Vivo incluido en cada hotel. Integraciones sujetas a disponibilidad y conexión verificada.');

ALTER TABLE public.suite_subscriptions ADD CONSTRAINT suite_subscriptions_catalog_plan_fk FOREIGN KEY (plan_key) REFERENCES public.suite_plans(key) ON UPDATE RESTRICT ON DELETE RESTRICT;

CREATE FUNCTION public.suite_plan_catalog_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.key IS DISTINCT FROM OLD.key THEN RAISE EXCEPTION 'Plan key is immutable'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.suite_plan_catalog_guard() FROM public, anon, authenticated;
CREATE TRIGGER suite_plan_catalog_updated BEFORE INSERT OR UPDATE ON public.suite_plans FOR EACH ROW EXECUTE FUNCTION public.suite_plan_catalog_guard();