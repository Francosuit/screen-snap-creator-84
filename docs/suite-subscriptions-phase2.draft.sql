ALTER TABLE public.suite_subscriptions ADD COLUMN starts_at timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION public.suite_is_suite_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=(select auth.uid()) AND role='suite_admin');
$$;
REVOKE ALL ON FUNCTION public.suite_is_suite_admin() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_is_suite_admin() TO authenticated,service_role;

CREATE FUNCTION public.suite_subscription_access(_organization uuid) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.suite_subscriptions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.suite_subscriptions WHERE organization_id=_organization;
  IF NOT FOUND THEN RETURN 'full'; END IF;
  IF s.status='trialing' AND s.trial_ends_at IS NOT NULL AND s.trial_ends_at<=now() THEN RETURN 'read_only'; END IF;
  IF s.status IN ('trialing','active','pending_payment','past_due') THEN RETURN 'full'; END IF;
  RETURN 'read_only';
END $$;
REVOKE ALL ON FUNCTION public.suite_subscription_access(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_subscription_access(uuid) TO authenticated,service_role;

CREATE FUNCTION public.suite_module_allowed(_organization uuid,_module text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.suite_subscriptions%ROWTYPE; allowed boolean;
BEGIN
  SELECT * INTO s FROM public.suite_subscriptions WHERE organization_id=_organization;
  IF NOT FOUND THEN RETURN true; END IF;
  SELECT _module=ANY(p.modules) INTO allowed FROM public.suite_plans p WHERE p.key=s.plan_key;
  RETURN COALESCE(allowed,false);
END $$;
REVOKE ALL ON FUNCTION public.suite_module_allowed(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_module_allowed(uuid,text) TO authenticated,service_role;

CREATE FUNCTION public.suite_integration_allowed(_organization uuid,_integration text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.suite_subscriptions%ROWTYPE; allowed boolean;
BEGIN
  SELECT * INTO s FROM public.suite_subscriptions WHERE organization_id=_organization;
  IF NOT FOUND THEN RETURN true; END IF;
  SELECT _integration=ANY(p.integrations) INTO allowed FROM public.suite_plans p WHERE p.key=s.plan_key;
  RETURN COALESCE(allowed,false);
END $$;
REVOKE ALL ON FUNCTION public.suite_integration_allowed(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_integration_allowed(uuid,text) TO authenticated,service_role;

CREATE FUNCTION public.suite_organization_usage(_organization uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  WITH hotel_ids AS (SELECT id FROM public.hotels WHERE org_owner=_organization AND NOT archived),
  people AS (
    SELECT org_owner AS user_id FROM public.hotels WHERE org_owner=_organization AND NOT archived
    UNION
    SELECT m.user_id FROM public.hotel_members m JOIN hotel_ids h ON h.id=m.hotel_id WHERE m.active
  ), counts AS (
    SELECT (SELECT count(*) FROM hotel_ids)::int AS hotels,
      (SELECT count(*) FROM public.hotel_rooms r JOIN hotel_ids h ON h.id=r.hotel_id WHERE NOT r.archived)::int AS rooms,
      (SELECT count(*) FROM people)::int AS users
  ) SELECT jsonb_build_object('hotels',hotels,'rooms',rooms,'users',users) FROM counts;
$$;
REVOKE ALL ON FUNCTION public.suite_organization_usage(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_organization_usage(uuid) TO authenticated,service_role;

CREATE FUNCTION public.suite_assert_operational(_organization uuid,_module text) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF public.suite_subscription_access(_organization)<>'full' THEN RAISE EXCEPTION 'subscription_read_only' USING ERRCODE='42501'; END IF;
  IF NOT public.suite_module_allowed(_organization,_module) THEN RAISE EXCEPTION 'module_not_included:%',_module USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.suite_assert_operational(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_assert_operational(uuid,text) TO authenticated,service_role;

CREATE FUNCTION public.suite_assert_create(_organization uuid,_kind text,_module text) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE s public.suite_subscriptions%ROWTYPE; p public.suite_plans%ROWTYPE; usage jsonb; capacity integer; current integer;
BEGIN
  PERFORM public.suite_assert_operational(_organization,_module);
  IF _kind NOT IN ('hotels','rooms','users') THEN RAISE EXCEPTION 'invalid_limit_kind'; END IF;
  SELECT * INTO s FROM public.suite_subscriptions WHERE organization_id=_organization;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO p FROM public.suite_plans WHERE key=s.plan_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable' USING ERRCODE='42501'; END IF;
  capacity:=CASE _kind WHEN 'hotels' THEN p.max_hotels WHEN 'rooms' THEN p.max_rooms ELSE p.max_users END;
  IF capacity IS NULL THEN RETURN; END IF;
  usage:=public.suite_organization_usage(_organization);
  current:=(usage->>_kind)::int;
  IF current>=capacity THEN RAISE EXCEPTION 'limit_%',_kind USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.suite_assert_create(uuid,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_assert_create(uuid,text,text) TO authenticated,service_role;

CREATE FUNCTION public.suite_assert_user_create(_organization uuid,_user uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  PERFORM public.suite_assert_operational(_organization,'personal');
  IF EXISTS (
    SELECT 1 FROM public.hotel_members m JOIN public.hotels h ON h.id=m.hotel_id
    WHERE h.org_owner=_organization AND NOT h.archived AND m.active AND m.user_id=_user
  ) OR EXISTS (SELECT 1 FROM public.hotels WHERE org_owner=_organization AND org_owner=_user AND NOT archived) THEN RETURN; END IF;
  PERFORM public.suite_assert_create(_organization,'users','personal');
END $$;
REVOKE ALL ON FUNCTION public.suite_assert_user_create(uuid,uuid) FROM PUBLIC        ,anon;
GRANT EXECUTE ON FUNCTION public.suite_assert_user_create(uuid,uuid) TO authenticated,service_role;

CREATE FUNCTION public.suite_assert_plan_change(_organization uuid,_target text) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE p public.suite_plans%ROWTYPE; usage jsonb;
BEGIN
  SELECT * INTO p FROM public.suite_plans WHERE key=_target AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable' USING ERRCODE='42501'; END IF;
  usage:=public.suite_organization_usage(_organization);
  IF p.max_hotels IS NOT NULL AND (usage->>'hotels')::int>p.max_hotels THEN RAISE EXCEPTION 'limit_hotels' USING ERRCODE='42501'; END IF;
  IF p.max_rooms IS NOT NULL AND (usage->>'rooms')::int>p.max_rooms THEN RAISE EXCEPTION 'limit_rooms' USING ERRCODE='42501'; END IF;
  IF p.max_users IS NOT NULL AND (usage->>'users')::int>p.max_users THEN RAISE EXCEPTION 'limit_users' USING ERRCODE='42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.suite_assert_plan_change(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_assert_plan_change(uuid,text) TO authenticated,service_role;

CREATE OR REPLACE FUNCTION public.suite_log_subscription() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.plan_key=OLD.plan_key AND NEW.status=OLD.status AND NEW.starts_at=OLD.starts_at
    AND NEW.trial_ends_at IS NOT DISTINCT FROM OLD.trial_ends_at AND NEW.current_period_end IS NOT DISTINCT FROM OLD.current_period_end THEN RETURN NEW; END IF;
  NEW.updated_at:=now();
  INSERT INTO public.suite_subscription_events(organization_id,from_plan,to_plan,from_status,to_status,actor,reason)
  VALUES(NEW.organization_id,CASE WHEN TG_OP='UPDATE' THEN OLD.plan_key END,NEW.plan_key,
    CASE WHEN TG_OP='UPDATE' THEN OLD.status END,NEW.status,auth.uid(),nullif(current_setting('suite.subscription_reason',true),''));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_log_subscription() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.suite_admin_update_plan(_key text,_patch jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result public.suite_plans%ROWTYPE;
BEGIN
  IF NOT public.suite_is_suite_admin() THEN RAISE EXCEPTION 'suite_admin_required' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(_patch)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(_patch) k WHERE k NOT IN
    ('name','description','price_monthly_cents','price_yearly_cents','max_hotels','max_rooms','max_users','api_requests_per_minute','modules','integrations','features','active','display_order','commercial_terms','included_hotels','additional_hotel_price_monthly_cents','additional_hotel_price_yearly_cents')) THEN RAISE EXCEPTION 'invalid_plan_patch'; END IF;
  UPDATE public.suite_plans SET
    name=CASE WHEN _patch?'name' THEN _patch->>'name' ELSE name END,
    description=CASE WHEN _patch?'description' THEN _patch->>'description' ELSE description END,
    price_monthly_cents=CASE WHEN _patch?'price_monthly_cents' THEN (_patch->>'price_monthly_cents')::int ELSE price_monthly_cents END,
    price_yearly_cents=CASE WHEN _patch?'price_yearly_cents' THEN (_patch->>'price_yearly_cents')::int ELSE price_yearly_cents END,
    max_hotels=CASE WHEN _patch?'max_hotels' THEN (_patch->>'max_hotels')::int ELSE max_hotels END,
    max_rooms=CASE WHEN _patch?'max_rooms' THEN (_patch->>'max_rooms')::int ELSE max_rooms END,
    max_users=CASE WHEN _patch?'max_users' THEN (_patch->>'max_users')::int ELSE max_users END,
    api_requests_per_minute=CASE WHEN _patch?'api_requests_per_minute' THEN (_patch->>'api_requests_per_minute')::int ELSE api_requests_per_minute END,
    modules=CASE WHEN _patch?'modules' THEN ARRAY(SELECT jsonb_array_elements_text(_patch->'modules')) ELSE modules END,
    integrations=CASE WHEN _patch?'integrations' THEN ARRAY(SELECT jsonb_array_elements_text(_patch->'integrations')) ELSE integrations END,
    features=CASE WHEN _patch?'features' THEN ARRAY(SELECT jsonb_array_elements_text(_patch->'features')) ELSE features END,
    active=CASE WHEN _patch?'active' THEN (_patch->>'active')::boolean ELSE active END,
    display_order=CASE WHEN _patch?'display_order' THEN (_patch->>'display_order')::int ELSE display_order END,
    commercial_terms=CASE WHEN _patch?'commercial_terms' THEN _patch->>'commercial_terms' ELSE commercial_terms END,
    included_hotels=CASE WHEN _patch?'included_hotels' THEN (_patch->>'included_hotels')::int ELSE included_hotels END,
    additional_hotel_price_monthly_cents=CASE WHEN _patch?'additional_hotel_price_monthly_cents' THEN (_patch->>'additional_hotel_price_monthly_cents')::int ELSE additional_hotel_price_monthly_cents END,
    additional_hotel_price_yearly_cents=CASE WHEN _patch?'additional_hotel_price_yearly_cents' THEN (_patch->>'additional_hotel_price_yearly_cents')::int ELSE additional_hotel_price_yearly_cents END
  WHERE key=_key RETURNING * INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  RETURN to_jsonb(result);
END $$;
REVOKE ALL ON FUNCTION public.suite_admin_update_plan(text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_admin_update_plan(text,jsonb) TO authenticated;

CREATE FUNCTION public.suite_admin_set_subscription(_organization uuid,_plan_key text,_status text,_starts_at timestamptz,_trial_ends_at timestamptz,_current_period_end timestamptz,_reason text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE previous public.suite_subscriptions%ROWTYPE; result public.suite_subscriptions%ROWTYPE; target public.suite_plans%ROWTYPE; start_value timestamptz;
BEGIN
  IF NOT public.suite_is_suite_admin() THEN RAISE EXCEPTION 'suite_admin_required' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.hotels WHERE org_owner=_organization) THEN RAISE EXCEPTION 'organization_unavailable'; END IF;
  IF _status NOT IN ('trialing','active','pending_payment','past_due','suspended','canceled','expired') THEN RAISE EXCEPTION 'invalid_subscription_status'; END IF;
  IF length(trim(COALESCE(_reason,'')))<1 OR length(_reason)>500 THEN RAISE EXCEPTION 'subscription_reason_required'; END IF;
  SELECT * INTO target FROM public.suite_plans WHERE key=_plan_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(_organization::text,1515));
  SELECT * INTO previous FROM public.suite_subscriptions WHERE organization_id=_organization FOR UPDATE;
  IF NOT FOUND THEN
    IF _status NOT IN ('trialing','active') THEN RAISE EXCEPTION 'invalid_initial_subscription'; END IF;
  ELSIF _status IS DISTINCT FROM previous.status AND NOT (
    (previous.status='trialing' AND _status IN ('active','pending_payment','canceled','expired')) OR
    (previous.status='active' AND _status IN ('pending_payment','past_due','suspended','canceled')) OR
    (previous.status='pending_payment' AND _status IN ('active','past_due','canceled')) OR配不上
    (previous.status='past_due' AND _status IN ('active','suspended','canceled')) OR
    (previous.status='suspended' AND _status IN ('active','canceled')) OR
    (previous.status IN ('canceled','expired') AND _status='active')
  ) THEN RAISE EXCEPTION 'invalid_subscription_transition'; END IF;
  IF NOT FOUND AND NOT target.active THEN RAISE EXCEPTION 'plan_unavailable' USING ERRCODE='42501'; END IF;
  IF FOUND AND _plan_key IS DISTINCT FROM previous.plan_key THEN PERFORM public.suite_assert_plan_change(_organization,_plan_key); END IF;
  start_value:=COALESCE(_starts_at,previous.starts_at,now());
  IF _status='trialing' AND _trial_ends_at IS NULL THEN RAISE EXCEPTION 'trial_end_required'; END IF;
  IF _trial_ends_at IS NOT NULL AND _trial_ends_at<=start_value THEN RAISE EXCEPTION 'invalid_trial_period'; END IF;
  IF _current_period_end IS NOT NULL AND _current_period_end<=start_value THEN RAISE EXCEPTION 'invalid_current_period'; END IF;
  PERFORM set_config('suite.subscription_reason',trim(_reason),true);
  IF previous.organization_id IS NULL THEN
    INSERT INTO public.suite_subscriptions(organization_id,plan_key,status,starts_at,trial_ends_at,current_period_end)
    VALUES(_organization,_plan_key,_status,start_value,_trial_ends_at,_current_period_end) RETURNING * INTO result;
  ELSE
    UPDATE public.suite_subscriptions SET plan_key=_plan_key,status=_status,starts_at=start_value,trial_ends_at=_trial_ends_at,current_period_end=_current_period_end
    WHERE organization_id=_organization RETURNING * INTO result;
  END IF;
  RETURN to_jsonb(result);
END $$;
REVOKE ALL ON FUNCTION public.suite_admin_set_subscription(uuid,text,text,timestamptz,timestamptz,timestamptz,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_admin_set_subscription(uuid,text,text,timestamptz,timestamptz,timestamptz,text) TO authenticated;

CREATE FUNCTION public.suite_admin_commercial_overview() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE organizations jsonb; events jsonb;
BEGIN
  IF NOT public.suite_is_suite_admin() THEN RAISE EXCEPTION 'suite_admin_required' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('organizationId',o.id,'name',COALESCE(nullif(p.company_name,''),o.name),'usage',u,'subscription',s), '[]'::jsonb) INTO organizations
  FROM (SELECT DISTINCT h.org_owner AS id,min(h.name) AS name FROM public.hotels h GROUP BY h.org_owner) o
  LEFT JOIN public.profiles p ON p.id=o.id
  CROSS JOIN LATERAL public.suite_organization_usage(o.id) u
  LEFT JOIN LATERAL (SELECT to_jsonb(s) AS s FROM public.suite_subscriptions s WHERE s.organization_id=o.id) s ON true;
  SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e.at DESC,e.id DESC),'[]'::jsonb) INTO events
  FROM (SELECT * FROM public.suite_subscription_events ORDER BY at DESC,id DESC LIMIT 500) e;
  RETURN jsonb_build_object('organizations',organizations,'events',events);
END $$;
REVOKE ALL ON FUNCTION public.suite_admin_commercial_overview() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.suite_admin_commercial_overview() TO authenticated;

CREATE OR REPLACE FUNCTION public.suite_can_access(_hotel uuid,_module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS(SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND h.org_owner=(select auth.uid()) AND public.suite_module_allowed(h.org_owner,_module))
    OR EXISTS(SELECT 1 FROM public.hotel_members m JOIN public.hotels h ON h.id=m.hotel_id WHERE m.hotel_id=_hotel AND m.user_id=(select auth.uid()) AND m.active
      AND _module=ANY(public.suite_role_modules(m.role)) AND (m.modules IS NULL OR _module=ANY(m.modules)) AND public.suite_module_allowed(h.org_owner,_module));
$$;

CREATE FUNCTION public.suite_hotel_subscription_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF TG_OP='INSERT' THEN PERFORM public.suite_assert_create(NEW.org_owner,'hotels','hotel');
  ELSE PERFORM public.suite_assert_operational(OLD.org_owner,'configuracion'); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suite_hotel_subscription_guard BEFORE INSERT OR UPDATE ON public.hotels FOR EACH ROW EXECUTE FUNCTION public.suite_hotel_subscription_guard();

CREATE FUNCTION public.suite_room_subscription_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid;
BEGIN
  SELECT h.org_owner INTO org FROM public.hotels h WHERE h.id=COALESCE(NEW.hotel_id,OLD.hotel_id);
  IF TG_OP='INSERT' THEN PERFORM public.suite_assert_create(org,'rooms','habitaciones');
  ELSE PERFORM public.suite_assert_operational(org,'habitaciones'); END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER suite_room_subscription_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hotel_rooms FOR EACH ROW EXECUTE FUNCTION public.suite_room_subscription_guard();

CREATE FUNCTION public.suite_floor_subscription_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid;
BEGIN
  SELECT h.org_owner INTO org FROM public.hotels h WHERE h.id=COALESCE(NEW.hotel_id,OLD.hotel_id);
  PERFORM public.suite_assert_operational(org,'habitaciones'); RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER suite_floor_subscription_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hotel_floors FOR EACH ROW EXECUTE FUNCTION public.suite_floor_subscription_guard();

CREATE FUNCTION public.suite_member_subscription_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid;
BEGIN
  SELECT h.org_owner INTO org FROM public.hotels h WHERE h.id=COALESCE(NEW.hotel_id,OLD.hotel_id);
  IF TG_OP='INSERT' AND NEW.active THEN PERFORM public.suite_assert_user_create(org,NEW.user_id);
  ELSIF TG_OP='UPDATE' AND NEW.active AND NOT OLD.active THEN PERFORM public.suite_assert_user_create(org,NEW.user_id);
  ELSE PERFORM public.suite_assert_operational(org,'personal'); END IF;
  RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER suite_member_subscription_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hotel_members FOR EACH ROW EXECUTE FUNCTION public.suite_member_subscription_guard();

CREATE FUNCTION public.suite_invite_subscription_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid;
BEGIN
  SELECT h.org_owner INTO org FROM public.hotels h WHERE h.id=COALESCE(NEW.hotel_id,OLD.hotel_id);
  PERFORM public.suite_assert_operational(org,'personal'); RETURN COALESCE(NEW,OLD);
END $$;
CREATE TRIGGER suite_invite_subscription_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hotel_invites FOR EACH ROW EXECUTE FUNCTION public.suite_invite_subscription_guard();

CREATE OR REPLACE FUNCTION public.suite_apply_operations(_hotel uuid,_changes jsonb) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE c jsonb; table_name text; current_data jsonb; affected int; org uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_hotel_member(_hotel,auth.uid()) THEN RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
  SELECT h.org_owner INTO org FROM public.hotels h WHERE h.id=_hotel;
  IF jsonb_typeof(_changes)<>'array' OR jsonb_array_length(_changes)>200 THEN RAISE EXCEPTION 'Invalid operation batch'; END IF;
  PERFORM set_config('suite.operation_batch','on',true); PERFORM pg_advisory_xact_lock(hashtextextended(_hotel::text,0));
  FOR c IN SELECT value FROM jsonb_array_elements(_changes) LOOP
    IF COALESCE(c->>'entity','') NOT IN ('guests','reservations','tasks','incidents','room_operations') THEN RAISE EXCEPTION 'Unknown entity'; END IF;
    PERFORM public.suite_assert_operational(org,CASE c->>'entity' WHEN 'guests' THEN 'huespedes' WHEN 'reservations' THEN 'reservas' WHEN 'room_operations' THEN 'habitaciones' ELSE 'tareas' END);
    table_name='hotel_'||(c->>'entity');
    EXECUTE format('SELECT data FROM public.%I WHERE hotel_id=$1 AND id=$2 FOR UPDATE',table_name) INTO current_data USING _hotel,c->>'id';
    IF current_data IS DISTINCT FROM NULLIF(c->'before','null'::jsonb) THEN RAISE EXCEPTION 'Another user changed this record; reload and retry' USING ERRCODE='40001'; END IF;
    IF c->'after' IS NULL OR c->'after'='null'::jsonb THEN EXECUTE format('DELETE FROM public.%I WHERE hotel_id=$1 AND id=$2',table_name) USING _hotel,c->>'id';
    ELSIF current_data IS NULL THEN EXECUTE format('INSERT INTO public.%I(hotel_id,id,data) VALUES($1,$2,$3)',table_name) USING _hotel,c->>'id',c->'after';
    ELSE EXECUTE format('UPDATE public.%I SET data=$3 WHERE hotel_id=$1 AND id=$2',table_name) USING _hotel,c->>'id',c->'after'; END IF;
    GET DIAGNOSTICS affected=ROW_COUNT; IF affected<>1 THEN RAISE EXCEPTION 'Operation not permitted' USING ERRCODE='42501'; END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.suite_create_api_integration(_id uuid,_hotel uuid,_name text,_permissions text[],_key_prefix text,_key_hash text,_api_key_ciphertext text,_secret text,_created_by uuid,_mappings jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE m jsonb; org uuid;
BEGIN
  SELECT h.org_owner INTO org FROM public.hotels h WHERE h.id=_hotel AND NOT h.archived;
  IF org IS NULL OR jsonb_typeof(_mappings)<>'array' OR jsonb_array_length(_mappings)>100 THEN RAISE EXCEPTION 'Invalid API hotel or mappings' USING ERRCODE='42501'; END IF;
  PERFORM public.suite_assert_operational(org,'integraciones');
  IF NOT public.suite_integration_allowed(org,'suite_api') THEN RAISE EXCEPTION 'integration_not_included:suite_api' USING ERRCODE='42501'; END IF;
  INSERT INTO public.suite_api_integrations(id,hotel_id,organization_id,name,property_id,permissions,key_prefix,key_hash,api_key_ciphertext,signing_secret_ciphertext,created_by) VALUES(_id,_hotel,org,_name,'suite-'||_id::text,_permissions,_key_prefix,_key_hash,_api_key_ciphertext,_secret,_created_by);
  FOR m IN SELECT value FROM jsonb_array_elements(_mappings) LOOP INSERT INTO public.suite_api_mappings(integration_id,hotel_id,external_code,room_number) VALUES(_id,_hotel,m->>'externalCode',m->>'roomNumber'); END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.suite_configure_api_integration(_integration uuid,_hotel uuid,_name text,_permissions text[],_mappings jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE m jsonb; org uuid;
BEGIN
  SELECT i.organization_id INTO org FROM public.suite_api_integrations i WHERE i.id=_integration AND i.hotel_id=_hotel AND i.status='active';
  IF org IS NULL OR jsonb_typeof(_mappings)<>'array' OR jsonb_array_length(_mappings)>100 THEN RAISE EXCEPTION 'API integration not active' USING ERRCODE='42501'; END IF;
  PERFORM public.suite_assert_operational(org,'integraciones');
  IF NOT public.suite_integration_allowed(org,'suite_api') THEN RAISE EXCEPTION 'integration_not_included:suite_api' USING ERRCODE='42501'; END IF;
  UPDATE public.suite_api_integrations SET name=_name,permissions=_permissions WHERE id=_integration AND hotel_id=_hotel;
  DELETE FROM public.suite_api_mappings WHERE integration_id=_integration AND hotel_id=_hotel;
  FOR m IN SELECT value FROM jsonb_array_elements(_mappings) LOOP INSERT INTO public.suite_api_mappings(integration_id,hotel_id,external_code,room_number) VALUES(_integration,_hotel,m->>'externalCode',m->>'roomNumber'); END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.suite_rotate_api_integration(_integration uuid,_hotel uuid,_prefix text,_hash text,_api_key_ciphertext text,_secret text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid;
BEGIN
  SELECT i.organization_id INTO org FROM public.suite_api_integrations i WHERE i.id=_integration AND i.hotel_id=_hotel AND i.status='active';
  IF org IS NULL THEN RAISE EXCEPTION 'API integration not active' USING ERRCODE='42501'; END IF;
  PERFORM public.suite_assert_operational(org,'integraciones');
  IF NOT public.suite_integration_allowed(org,'suite_api') THEN RAISE EXCEPTION 'integration_not_included:suite_api' USING ERRCODE='42501'; END IF;
  UPDATE public.suite_api_integrations SET key_prefix=_prefix,key_hash=_hash,api_key_ciphertext=_api_key_ciphertext,signing_secret_ciphertext=_secret,credential_version=credential_version+1,rotated_at=now(),last_used_at=NULL WHERE id=_integration AND hotel_id=_hotel AND status='active';
END $$;

CREATE OR REPLACE FUNCTION public.suite_apply_api_reservation(_integration uuid,_expected_version bigint,_guest jsonb,_reservation jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE h uuid; org uuid; current_data jsonb; current_version bigint; rid text; gid text; incoming_revision bigint; stored_revision bigint;
BEGIN
  SELECT i.hotel_id,i.organization_id INTO h,org FROM public.suite_api_integrations i WHERE i.id=_integration AND i.status='active' AND 'reservations:write'=ANY(i.permissions);
  IF h IS NULL OR NOT EXISTS(SELECT 1 FROM public.hotels x WHERE x.id=h AND x.org_owner=org AND NOT x.archived) THEN RAISE EXCEPTION 'API integration not authorized' USING ERRCODE='42501'; END IF;
  PERFORM public.suite_assert_operational(org,'reservas');
  IF NOT public.suite_integration_allowed(org,'suite_api') THEN RAISE EXCEPTION 'integration_not_included:suite_api' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(_guest)<>'object' OR jsonb_typeof(_reservation)<>'object' THEN RAISE EXCEPTION 'Invalid API reservation'; END IF;
  rid=_reservation->>'id'; gid=_reservation->>'guestId';
  IF rid IS NULL OR rid !~ '^A-[A-Za-z0-9_-]{1,64}$' OR gid IS NULL OR gid !~ '^ga-[A-Za-z0-9_-]{1,64}$' OR _guest->>'id'<>gid OR COALESCE(_reservation->'external'->>'integrationId','')<>_integration::text OR COALESCE(_reservation->'external'->>'provider','')<>'suite' THEN RAISE EXCEPTION 'Invalid API reservation scope' USING ERRCODE='42501'; END IF;
  incoming_revision=COALESCE((_reservation->'external'->>'revisionId')::bigint,0);
  PERFORM pg_advisory_xact_lock(hashtextextended(h::text,以示0));
  SELECT r.data,r.version INTO current_data,current_version FROM public.hotel_reservations r WHERE r.hotel_id=h AND r.id=rid FOR UPDATE;
  IF current_data IS NOT NULL THEN
    IF COALESCE(current_data->'external'->>'integrationId','')<>_integration::text THEN RAISE EXCEPTION 'API reservation scope denied' USING ERRCODE='42501'; END IF;
    stored_revision=COALESCE((current_data->'external'->>'revisionId')::bigint,0);
    IF stored_revision>=incoming_revision THEN RETURN jsonb_build_object('status','duplicate','version',current_version); END IF;
  END IF;
  IF (_expected_version IS NULL AND current_data IS NOT NULL) OR (_expected_version IS NOT NULL AND (current_data IS NULL OR current_version<>_expected_version)) THEN RETURN jsonb_build_object('status','conflict'); END IF;
  IF current_data IS NULL THEN
    INSERT INTO public.hotel_guests(hotel_id,id,data) VALUES(h,gid,_guest) ON CONFLICT(hotel_id,id) DO UPDATE SET data=EXCLUDED.data;
    INSERT INTO public.hotel_reservations(hotel_id,id,data) VALUES(h,rid,_reservation);
  ELSE
    INSERT INTO public.hotel_guests(hotel_id,id,data) VALUES(h,gid,_guest) ON CONFLICT(hotel_id,id) DO UPDATE SET data=EXCLUDED.data;
    UPDATE public.hotel_reservations SET data=_reservation WHERE hotel_id=h AND id=rid;
  END IF;
  RETURN jsonb_build_object('status','applied','version',COALESCE(current_version,0)+1);
EXCEPTION WHEN SQLSTATE '23P01' THEN RETURN jsonb_build_object('status','overlap');
END $$;

CREATE FUNCTION public.suite_api_entitlement(_integration uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid; allowed boolean; plan_limit integer;
BEGIN
  SELECT i.organization_id INTO org FROM public.suite_api_integrations i WHERE i.id=_integration AND i.status='active';
  IF org IS NULL THEN RETURN jsonb_build_object('allowed',false,'operational',false,'planRateLimit',null); END IF;
  allowed:=public.suite_integration_allowed(org,'suite_api');
  SELECT p.api_requests_per_minute INTO plan_limit FROM public.suite_subscriptions s JOIN public.suite_plans p ON p.key=s.plan_key WHERE s.organization_id=org;
  RETURN jsonb_build_object('allowed',allowed,'operational',public.suite_subscription_access(org)='full','planRateLimit',plan_limit);
END $$;
REVOKE ALL ON FUNCTION public.suite_api_entitlement(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.suite_api_entitlement(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.suite_api_consume_rate_limit(_integration uuid,_limit integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE n integer; org uuid; plan_limit integer;
BEGIN
  SELECT i.organization_id INTO org FROM public.suite_api_integrations i WHERE i.id=_integration AND i.status='active';
  IF org IS NULL OR NOT public.suite_integration_allowed(org,'suite_api') THEN RETURN false; END IF;
  SELECT p.api_requests_per_minute INTO plan_limit FROM public.suite_subscriptions s JOIN public.suite_plans p ON p.key=s.plan_key WHERE s.organization_id=org;
  INSERT INTO public.suite_api_rate_buckets(integration_id,window_start,request_count) VALUES(_integration,date_trunc('minute',now()),1)
  ON CONFLICT(integration_id,window_start) DO UPDATE SET request_count=suite_api_rate_buckets.request_count+1 RETURNING request_count INTO n;
  RETURN n<=LEAST(_limit,COALESCE(plan_limit,_limit));
END $$;
