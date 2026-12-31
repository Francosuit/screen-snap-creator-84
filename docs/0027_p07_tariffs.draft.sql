-- P0.7-A: isolated-only, additive aggregate; no reservation data is changed.
CREATE TABLE public.hotel_tariff_plans (
 hotel_id uuid NOT NULL REFERENCES public.hotels(id),
 id text NOT NULL, data jsonb NOT NULL, version bigint NOT NULL DEFAULT 1,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
 PRIMARY KEY (hotel_id,id)
);
GRANT SELECT,INSERT,UPDATE ON public.hotel_tariff_plans TO authenticated;
GRANT ALL ON public.hotel_tariff_plans TO service_role;
ALTER TABLE public.hotel_tariff_plans ENABLE ROW LEVEL SECURITY;
CREATE POLICY tariff_read ON public.hotel_tariff_plans FOR SELECT TO authenticated USING (
 public.suite_can_access(hotel_id,'reservas') OR public.suite_can_access(hotel_id,'control'));
CREATE POLICY tariff_insert ON public.hotel_tariff_plans FOR INSERT TO authenticated WITH CHECK (
 public.suite_can_access(hotel_id,'control') AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['owner','director','revenue']::public.hotel_role[]));
CREATE POLICY tariff_update ON public.hotel_tariff_plans FOR UPDATE TO authenticated USING (
 public.suite_can_access(hotel_id,'control') AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['owner','director','revenue']::public.hotel_role[])) WITH CHECK (
 public.suite_can_access(hotel_id,'control') AND public.has_hotel_role(hotel_id,(select auth.uid()),ARRAY['owner','director','revenue']::public.hotel_role[]));
CREATE FUNCTION public.suite_tariff_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE p jsonb; r jsonb; d text; v numeric;
BEGIN
 p:=NEW.data;
 IF TG_OP='UPDATE' AND (NEW.hotel_id<>OLD.hotel_id OR NEW.id<>OLD.id) THEN RAISE EXCEPTION 'Immutable tariff identity' USING ERRCODE='23514'; END IF;
 IF jsonb_typeof(p)<>'object' OR p->>'id' IS DISTINCT FROM NEW.id OR length(NEW.id) NOT BETWEEN 1 AND 80
 OR length(trim(coalesce(p->>'name',''))) NOT BETWEEN 1 AND 100 OR p->>'currency' IS DISTINCT FROM 'EUR'
 OR jsonb_typeof(p->'rules') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'rules')>50
 OR (p->'cancellationTerms'<>'null'::jsonb AND (jsonb_typeof(p->'cancellationTerms')<>'string' OR length(p->>'cancellationTerms')>4000)) THEN
 RAISE EXCEPTION 'Invalid tariff plan' USING ERRCODE='23514'; END IF;
 IF (SELECT count(*)<>count(DISTINCT x->>'id') FROM jsonb_array_elements(p->'rules') x) THEN RAISE EXCEPTION 'Duplicate season' USING ERRCODE='23514'; END IF;
 FOR r IN SELECT p UNION ALL SELECT value FROM jsonb_array_elements(p->'rules') LOOP
  FOREACH d IN ARRAY ARRAY['closed','closedArrival','closedDeparture'] LOOP
   IF jsonb_typeof(r->d) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid closure' USING ERRCODE='23514'; END IF;
  END LOOP;
  FOREACH d IN ARRAY ARRAY['priceCents','minNights','maxNights'] LOOP
   IF NOT r ? d THEN RAISE EXCEPTION 'Missing condition' USING ERRCODE='23514'; END IF;
   IF r->d<>'null'::jsonb THEN
    IF jsonb_typeof(r->d)<>'number' THEN RAISE EXCEPTION 'Invalid condition' USING ERRCODE='23514'; END IF;
    v:=(r->>d)::numeric;
    IF v<>trunc(v) OR v<(CASE WHEN d='priceCents' THEN 0 ELSE 1 END) OR v>(CASE WHEN d='priceCents' THEN 100000000 ELSE 366 END) THEN RAISE EXCEPTION 'Invalid range' USING ERRCODE='23514'; END IF;
   END IF;
  END LOOP;
  IF (r->>'minNights')::int>(r->>'maxNights')::int THEN RAISE EXCEPTION 'Invalid stay limits' USING ERRCODE='23514'; END IF;
 END LOOP;
 IF jsonb_typeof(p->'active') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid active state' USING ERRCODE='23514'; END IF;
 FOREACH d IN ARRAY ARRAY['validFrom','validTo'] LOOP
  IF NOT p ? d OR (p->d<>'null'::jsonb AND (p->>d !~ '^\d{4}-\d{2}-\d{2}$' OR ((p->>d)::date)::text<>p->>d)) THEN RAISE EXCEPTION 'Invalid validity' USING ERRCODE='23514'; END IF;
 END LOOP;
 IF p->>'validFrom'>=p->>'validTo' THEN RAISE EXCEPTION 'Invalid validity range' USING ERRCODE='23514'; END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p->'rules') LOOP
  IF length(coalesce(r->>'id','')) NOT BETWEEN 1 AND 80 OR r->>'scope' NOT IN ('hotel','type','room') OR NOT r ? 'target'
  OR length(r->>'target')>100 OR (r->>'scope'='hotel' AND r->>'target'<>'') THEN RAISE EXCEPTION 'Invalid scope' USING ERRCODE='23514'; END IF;
  IF r->>'scope'='room' AND NOT EXISTS(SELECT 1 FROM hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=r->>'target' AND NOT archived) THEN RAISE EXCEPTION 'Unknown hotel room' USING ERRCODE='23514'; END IF;
  IF r->>'scope'='type' AND NOT EXISTS(SELECT 1 FROM hotel_rooms WHERE hotel_id=NEW.hotel_id AND type=r->>'target' AND NOT archived) THEN RAISE EXCEPTION 'Unknown hotel category' USING ERRCODE='23514'; END IF;
  FOREACH d IN ARRAY ARRAY['from','to'] LOOP
   IF r->>d IS NULL OR r->>d !~ '^\d{4}-\d{2}-\d{2}$' OR ((r->>d)::date)::text<>r->>d THEN RAISE EXCEPTION 'Invalid season date' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF r->>'from'>=r->>'to' OR jsonb_typeof(r->'priority') IS DISTINCT FROM 'number' OR (r->>'priority')::numeric<>trunc((r->>'priority')::numeric) OR (r->>'priority')::int NOT BETWEEN 0 AND 1000 THEN RAISE EXCEPTION 'Invalid season range' USING ERRCODE='23514'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p->'rules') a JOIN jsonb_array_elements(p->'rules') b ON a->>'id'<b->>'id' AND a->>'scope'=b->>'scope' AND a->>'target'=b->>'target' AND a->>'priority'=b->>'priority' AND a->>'from'<b->>'to' AND b->>'from'<a->>'to') THEN RAISE EXCEPTION 'Ambiguous overlapping seasons' USING ERRCODE='23514'; END IF;
 NEW.version:=CASE WHEN TG_OP='INSERT' THEN 1 ELSE OLD.version+1 END;
 NEW.updated_at:=now(); NEW.updated_by:=auth.uid(); RETURN NEW;
END $$;
CREATE TRIGGER tariff_guard BEFORE INSERT OR UPDATE ON public.hotel_tariff_plans FOR EACH ROW EXECUTE FUNCTION public.suite_tariff_guard();
CREATE FUNCTION public.suite_save_tariff(_hotel uuid,_id text,_expected bigint,_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE result hotel_tariff_plans;
BEGIN
 IF NOT (suite_can_access(_hotel,'control') AND has_hotel_role(_hotel,auth.uid(),ARRAY['owner','director','revenue']::hotel_role[])) THEN RAISE EXCEPTION 'Tariff access denied' USING ERRCODE='42501'; END IF;
 IF _expected=0 THEN
  INSERT INTO hotel_tariff_plans(hotel_id,id,data) VALUES(_hotel,_id,_data) ON CONFLICT DO NOTHING RETURNING * INTO result;
 ELSE
  UPDATE hotel_tariff_plans SET data=_data WHERE hotel_id=_hotel AND id=_id AND version=_expected RETURNING * INTO result;
 END IF;
 IF result.id IS NULL THEN RAISE EXCEPTION 'Tariff version conflict' USING ERRCODE='40001'; END IF;
 RETURN jsonb_build_object('plan',result.data,'version',result.version);
END $$;
REVOKE ALL ON FUNCTION public.suite_save_tariff(uuid,text,bigint,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_save_tariff(uuid,text,bigint,jsonb) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.suite_tariff_guard() FROM PUBLIC,anon;
