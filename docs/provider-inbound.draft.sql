-- Additive only: atomic inbound bookings from external providers + durable feed position.
-- Creates three new tables and two server-only functions. No existing row, table, function or policy is changed.

CREATE TABLE public.suite_provider_bookings (
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$' AND provider <> 'suite'),
  environment text NOT NULL CHECK (environment IN ('test','staging','production')),
  property_id text NOT NULL CHECK (length(property_id) BETWEEN 1 AND 191),
  booking_code text NOT NULL CHECK (length(booking_code) BETWEEN 1 AND 191),
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  reservation_id text NOT NULL,
  revision_id bigint NOT NULL CHECK (revision_id > 0),
  revision_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, environment, property_id, booking_code),
  UNIQUE (hotel_id, reservation_id)
);
GRANT SELECT ON public.suite_provider_bookings TO authenticated;
GRANT ALL ON public.suite_provider_bookings TO service_role;
ALTER TABLE public.suite_provider_bookings ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_bookings_read ON public.suite_provider_bookings FOR SELECT TO authenticated
  USING (public.suite_can_access(hotel_id, 'integraciones'));

CREATE TABLE public.suite_provider_revisions (
  provider text NOT NULL,
  environment text NOT NULL,
  property_id text NOT NULL,
  revision_id bigint NOT NULL CHECK (revision_id > 0),
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  booking_code text NOT NULL,
  reservation_id text NOT NULL,
  revision_type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, environment, property_id, revision_id)
);
CREATE INDEX suite_provider_revisions_hotel_idx ON public.suite_provider_revisions (hotel_id, processed_at DESC);
GRANT SELECT ON public.suite_provider_revisions TO authenticated;
GRANT ALL ON public.suite_provider_revisions TO service_role;
ALTER TABLE public.suite_provider_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_revisions_read ON public.suite_provider_revisions FOR SELECT TO authenticated
  USING (public.suite_can_access(hotel_id, 'integraciones'));

CREATE TABLE public.suite_provider_cursors (
  provider text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$' AND provider <> 'suite'),
  environment text NOT NULL CHECK (environment IN ('test','staging','production')),
  property_id text NOT NULL CHECK (length(property_id) BETWEEN 1 AND 191),
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  last_revision bigint NOT NULL DEFAULT 0 CHECK (last_revision >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, environment, property_id),
  UNIQUE (hotel_id, provider, environment)
);
GRANT SELECT ON public.suite_provider_cursors TO authenticated;
GRANT ALL ON public.suite_provider_cursors TO service_role;
ALTER TABLE public.suite_provider_cursors ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_cursors_read ON public.suite_provider_cursors FOR SELECT TO authenticated
  USING (public.suite_can_access(hotel_id, 'integraciones'));

-- Guest + reservation + external mapping + processed revision in ONE transaction. Any error rolls back all four.
CREATE FUNCTION public.suite_apply_provider_reservation(_hotel uuid, _organization uuid, _provider text, _environment text, _property text, _expected_version bigint, _guest jsonb, _reservation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE current_data jsonb; current_version bigint; rid text; gid text; code text; rtype text; ext jsonb; incoming bigint; stored bigint; mapped_reservation text;
BEGIN
  IF _provider IS DISTINCT FROM 'quendoo' OR _environment IS NULL OR _environment NOT IN ('test','staging','production') OR _property IS NULL OR length(_property) NOT BETWEEN 1 AND 191 THEN RAISE EXCEPTION 'Provider not supported' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hotels x WHERE x.id=_hotel AND x.org_owner=_organization AND NOT x.archived) THEN RAISE EXCEPTION 'Provider hotel not authorized' USING ERRCODE='42501'; END IF;
  IF _guest IS NULL OR _reservation IS NULL OR jsonb_typeof(_guest)<>'object' OR jsonb_typeof(_reservation)<>'object' THEN RAISE EXCEPTION 'Invalid provider reservation'; END IF;
  rid=_reservation->>'id'; gid=_reservation->>'guestId'; ext=_reservation->'external'; code=ext->>'bookingCode'; rtype=COALESCE(ext->>'revisionType','');
  IF rid IS NULL OR rid !~ '^Q-[A-Za-z0-9_-]{1,64}$' OR gid IS NULL OR gid !~ '^gq-[A-Za-z0-9_-]{1,64}$' OR _guest->>'id' IS DISTINCT FROM gid
     OR ext->>'provider' IS DISTINCT FROM _provider OR ext->>'environment' IS DISTINCT FROM _environment OR ext->>'propertyId' IS DISTINCT FROM _property
     OR code IS NULL OR length(code) NOT BETWEEN 1 AND 191 OR COALESCE(ext->>'revisionId','') !~ '^[0-9]{1,18}$' THEN RAISE EXCEPTION 'Invalid provider reservation scope' USING ERRCODE='42501'; END IF;
  incoming=(ext->>'revisionId')::bigint;
  IF incoming<1 THEN RAISE EXCEPTION 'Invalid provider revision' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(_hotel::text,0));
  -- One external property feeds exactly one hotel.
  IF EXISTS (SELECT 1 FROM public.suite_provider_bookings b WHERE b.provider=_provider AND b.environment=_environment AND b.property_id=_property AND b.hotel_id<>_hotel)
     OR EXISTS (SELECT 1 FROM public.suite_provider_cursors c WHERE c.provider=_provider AND c.environment=_environment AND c.property_id=_property AND c.hotel_id<>_hotel) THEN RAISE EXCEPTION 'Provider property belongs to another hotel' USING ERRCODE='42501'; END IF;
  SELECT b.reservation_id INTO mapped_reservation FROM public.suite_provider_bookings b WHERE b.provider=_provider AND b.environment=_environment AND b.property_id=_property AND b.booking_code=code FOR UPDATE;
  IF mapped_reservation IS NOT NULL AND mapped_reservation<>rid THEN RAISE EXCEPTION 'Provider booking mapped to another reservation' USING ERRCODE='42501'; END IF;
  SELECT r.data,r.version INTO current_data,current_version FROM public.hotel_reservations r WHERE r.hotel_id=_hotel AND r.id=rid FOR UPDATE;
  IF current_data IS NOT NULL THEN
    IF current_data->'external'->>'provider' IS DISTINCT FROM _provider OR current_data->'external'->>'environment' IS DISTINCT FROM _environment OR current_data->'external'->>'propertyId' IS DISTINCT FROM _property OR current_data->'external'->>'bookingCode' IS DISTINCT FROM code THEN RAISE EXCEPTION 'Provider reservation scope denied' USING ERRCODE='42501'; END IF;
    stored=COALESCE((current_data->'external'->>'revisionId')::bigint,0);
    IF stored>=incoming THEN
      -- Reservations saved before this ledger existed gain their mapping on first contact.
      INSERT INTO public.suite_provider_bookings(provider,environment,property_id,booking_code,hotel_id,reservation_id,revision_id,revision_type)
        VALUES(_provider,_environment,_property,code,_hotel,rid,stored,COALESCE(current_data->'external'->>'revisionType','')) ON CONFLICT DO NOTHING;
      RETURN jsonb_build_object('status','duplicate','version',current_version);
    END IF;
  END IF;
  IF (_expected_version IS NULL AND current_data IS NOT NULL) OR (_expected_version IS NOT NULL AND (current_data IS NULL OR current_version<>_expected_version)) THEN RETURN jsonb_build_object('status','conflict'); END IF;
  INSERT INTO public.hotel_guests(hotel_id,id,data) VALUES(_hotel,gid,_guest) ON CONFLICT(hotel_id,id) DO UPDATE SET data=EXCLUDED.data;
  IF current_data IS NULL THEN INSERT INTO public.hotel_reservations(hotel_id,id,data) VALUES(_hotel,rid,_reservation);
  ELSE UPDATE public.hotel_reservations SET data=_reservation WHERE hotel_id=_hotel AND id=rid; END IF;
  INSERT INTO public.suite_provider_bookings(provider,environment,property_id,booking_code,hotel_id,reservation_id,revision_id,revision_type)
    VALUES(_provider,_environment,_property,code,_hotel,rid,incoming,rtype)
    ON CONFLICT(provider,environment,property_id,booking_code) DO UPDATE SET revision_id=EXCLUDED.revision_id,revision_type=EXCLUDED.revision_type,updated_at=now();
  INSERT INTO public.suite_provider_revisions(provider,environment,property_id,revision_id,hotel_id,booking_code,reservation_id,revision_type)
    VALUES(_provider,_environment,_property,incoming,_hotel,code,rid,rtype);
  RETURN jsonb_build_object('status','applied','version',COALESCE(current_version,0)+1);
EXCEPTION WHEN SQLSTATE '23P01' THEN RETURN jsonb_build_object('status','overlap');
END $$;
REVOKE ALL ON FUNCTION public.suite_apply_provider_reservation(uuid,uuid,text,text,text,bigint,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suite_apply_provider_reservation(uuid,uuid,text,text,text,bigint,jsonb,jsonb) TO service_role;

-- Feed position per provider property: only moves forward, only for the hotel that owns the property.
CREATE FUNCTION public.suite_advance_provider_cursor(_hotel uuid, _organization uuid, _provider text, _environment text, _property text, _revision bigint)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result bigint;
BEGIN
  IF _provider IS DISTINCT FROM 'quendoo' OR _revision IS NULL OR _revision<0 THEN RAISE EXCEPTION 'Provider not supported' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.hotels x WHERE x.id=_hotel AND x.org_owner=_organization AND NOT x.archived) THEN RAISE EXCEPTION 'Provider hotel not authorized' USING ERRCODE='42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.suite_provider_bookings b WHERE b.provider=_provider AND b.environment=_environment AND b.property_id=_property AND b.hotel_id<>_hotel) THEN RAISE EXCEPTION 'Provider property belongs to another hotel' USING ERRCODE='42501'; END IF;
  INSERT INTO public.suite_provider_cursors AS c(provider,environment,property_id,hotel_id,last_revision) VALUES(_provider,_environment,_property,_hotel,_revision)
    ON CONFLICT(provider,environment,property_id) DO UPDATE SET last_revision=GREATEST(c.last_revision,EXCLUDED.last_revision),updated_at=now() WHERE c.hotel_id=EXCLUDED.hotel_id
    RETURNING c.last_revision INTO result;
  IF result IS NULL THEN RAISE EXCEPTION 'Provider property belongs to another hotel' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.suite_advance_provider_cursor(uuid,uuid,text,text,text,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suite_advance_provider_cursor(uuid,uuid,text,text,text,bigint) TO service_role;
