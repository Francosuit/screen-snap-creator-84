-- Additive only: Integration Hub for Suite's direct channels. Three new tables and their functions.
-- No existing table, row, function or policy is changed. Channel payloads (guest data) are never readable from the browser.
CREATE TABLE public.suite_channel_connections (
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  channel text NOT NULL CHECK (channel IN ('booking','expedia','airbnb')),
  environment text NOT NULL DEFAULT 'production' CHECK (environment IN ('test','staging','production')),
  property_id text NOT NULL CHECK (length(property_id) BETWEEN 1 AND 191),
  property_name text CHECK (property_name IS NULL OR length(property_name) <= 160),
  access_requested_at timestamptz NOT NULL DEFAULT now(),
  -- Set only by the server once the channel has granted access and server-side credentials exist.
  credentials_ready boolean NOT NULL DEFAULT false,
  -- Set only after a real, authenticated exchange with the channel was saved in the PMS.
  verified_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  disconnected_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hotel_id, channel)
);
-- One external property feeds exactly one hotel.
CREATE UNIQUE INDEX suite_channel_connections_property_idx ON public.suite_channel_connections (channel, environment, property_id) WHERE disconnected_at IS NULL;

CREATE TABLE public.suite_channel_maps (
  hotel_id uuid NOT NULL,
  channel text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('room','rate')),
  external_code text NOT NULL CHECK (length(external_code) BETWEEN 1 AND 191),
  external_name text CHECK (external_name IS NULL OR length(external_name) <= 160),
  room_type text,
  room_number text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (hotel_id, channel, kind, external_code),
  FOREIGN KEY (hotel_id, channel) REFERENCES public.suite_channel_connections(hotel_id, channel) ON DELETE CASCADE,
  CHECK (room_type IS NOT NULL OR room_number IS NOT NULL),
  CHECK (kind = 'room' OR room_number IS NULL)
);

CREATE TABLE public.suite_channel_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hotel_id uuid NOT NULL REFERENCES public.hotels(id),
  channel text NOT NULL,
  environment text NOT NULL,
  property_id text NOT NULL,
  external_event_id text NOT NULL CHECK (length(external_event_id) BETWEEN 1 AND 191),
  kind text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','done','failed','dead')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  outcome text,
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (channel, environment, property_id, external_event_id)
);
CREATE INDEX suite_channel_events_due_idx ON public.suite_channel_events (next_attempt_at, id) WHERE status IN ('pending','failed','processing');
CREATE INDEX suite_channel_events_hotel_idx ON public.suite_channel_events (hotel_id, id DESC);

ALTER TABLE public.suite_channel_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suite_channel_maps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suite_channel_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suite_channel_connections, public.suite_channel_maps, public.suite_channel_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.suite_channel_connections, public.suite_channel_maps, public.suite_channel_events TO service_role;
GRANT SELECT ON public.suite_channel_connections, public.suite_channel_maps TO authenticated;
CREATE POLICY channel_connections_read ON public.suite_channel_connections FOR SELECT TO authenticated USING ((select public.suite_can_access(hotel_id, 'integraciones')));
CREATE POLICY channel_maps_read ON public.suite_channel_maps FOR SELECT TO authenticated USING ((select public.suite_can_access(hotel_id, 'integraciones')));

-- Module ceiling AND active owner/director role, both for the caller only.
CREATE FUNCTION public.suite_channel_admin(_hotel uuid) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND NOT h.archived)
     OR NOT public.suite_can_access(_hotel, 'integraciones')
     OR NOT public.has_hotel_role(_hotel, auth.uid(), ARRAY['owner','director']::public.hotel_role[]) THEN
    RAISE EXCEPTION 'channel_forbidden' USING ERRCODE='42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.suite_channel_admin(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.suite_channel_connect(_hotel uuid, _channel text, _property text, _property_name text, _environment text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE p text := btrim(COALESCE(_property,'')); n text := NULLIF(btrim(COALESCE(_property_name,'')),''); old public.suite_channel_connections;
BEGIN
  PERFORM public.suite_channel_admin(_hotel);
  IF _channel IS NULL OR _channel NOT IN ('booking','expedia','airbnb') OR _environment IS NULL OR _environment NOT IN ('test','staging','production')
     OR length(p) NOT BETWEEN 1 AND 191 OR length(COALESCE(n,'')) > 160 THEN RAISE EXCEPTION 'channel_invalid' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('channel:'||_channel||':'||_environment||':'||p, 0));
  IF EXISTS (SELECT 1 FROM public.suite_channel_connections c WHERE c.channel=_channel AND c.environment=_environment AND c.property_id=p AND c.hotel_id<>_hotel AND c.disconnected_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.suite_provider_bookings b WHERE b.provider=_channel AND b.environment=_environment AND b.property_id=p AND b.hotel_id<>_hotel)
     OR EXISTS (SELECT 1 FROM public.suite_provider_cursors c WHERE c.provider=_channel AND c.environment=_environment AND c.property_id=p AND c.hotel_id<>_hotel) THEN
    RAISE EXCEPTION 'channel_property_taken' USING ERRCODE='23505'; END IF;
  -- A hotel that already received bookings from one property of a channel cannot be pointed at another one.
  IF EXISTS (SELECT 1 FROM public.suite_provider_bookings b WHERE b.hotel_id=_hotel AND b.provider=_channel AND b.environment=_environment AND b.property_id<>p)
     OR EXISTS (SELECT 1 FROM public.suite_provider_cursors c WHERE c.hotel_id=_hotel AND c.provider=_channel AND c.environment=_environment AND c.property_id<>p) THEN
    RAISE EXCEPTION 'channel_property_locked' USING ERRCODE='23505'; END IF;
  SELECT * INTO old FROM public.suite_channel_connections c WHERE c.hotel_id=_hotel AND c.channel=_channel FOR UPDATE;
  IF old.hotel_id IS NULL THEN
    INSERT INTO public.suite_channel_connections(hotel_id,channel,environment,property_id,property_name,created_by) VALUES(_hotel,_channel,_environment,p,n,auth.uid());
  ELSIF old.property_id=p AND old.environment=_environment AND old.disconnected_at IS NULL THEN
    UPDATE public.suite_channel_connections SET property_name=n, updated_at=now() WHERE hotel_id=_hotel AND channel=_channel;
  ELSE
    -- Another property or a reconnection: nothing proven before carries over, and codes of another property are not reused.
    IF old.property_id<>p OR old.environment<>_environment THEN DELETE FROM public.suite_channel_maps m WHERE m.hotel_id=_hotel AND m.channel=_channel; END IF;
    UPDATE public.suite_channel_connections SET environment=_environment, property_id=p, property_name=n, access_requested_at=now(), credentials_ready=false,
      verified_at=NULL, last_error=NULL, disconnected_at=NULL, updated_at=now() WHERE hotel_id=_hotel AND channel=_channel;
  END IF;
  INSERT INTO public.audit_log(hotel_id,actor,entity,entity_key,action,after) VALUES(_hotel,auth.uid(),'channel_connection',_channel,'connected',jsonb_build_object('propertyId',p,'environment',_environment));
END $$;

CREATE FUNCTION public.suite_channel_disconnect(_hotel uuid, _channel text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.suite_channel_admin(_hotel);
  UPDATE public.suite_channel_connections SET disconnected_at=now(), credentials_ready=false, verified_at=NULL, updated_at=now()
    WHERE hotel_id=_hotel AND channel=_channel AND disconnected_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'channel_not_connected' USING ERRCODE='22023'; END IF;
  INSERT INTO public.audit_log(hotel_id,actor,entity,entity_key,action) VALUES(_hotel,auth.uid(),'channel_connection',_channel,'disconnected');
END $$;

-- Both targets empty removes the mapping. Targets must be real rooms or room types of this hotel.
CREATE FUNCTION public.suite_channel_set_map(_hotel uuid, _channel text, _kind text, _code text, _name text, _room_type text, _room_number text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c text := btrim(COALESCE(_code,'')); t text := NULLIF(btrim(COALESCE(_room_type,'')),''); r text := NULLIF(btrim(COALESCE(_room_number,'')),''); n text := NULLIF(btrim(COALESCE(_name,'')),'');
BEGIN
  PERFORM public.suite_channel_admin(_hotel);
  IF _kind IS NULL OR _kind NOT IN ('room','rate') OR length(c) NOT BETWEEN 1 AND 191 OR length(COALESCE(n,'')) > 160 OR (_kind='rate' AND r IS NOT NULL) THEN RAISE EXCEPTION 'channel_invalid' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.suite_channel_connections x WHERE x.hotel_id=_hotel AND x.channel=_channel AND x.disconnected_at IS NULL) THEN RAISE EXCEPTION 'channel_not_connected' USING ERRCODE='22023'; END IF;
  IF t IS NULL AND r IS NULL THEN
    DELETE FROM public.suite_channel_maps m WHERE m.hotel_id=_hotel AND m.channel=_channel AND m.kind=_kind AND m.external_code=c; RETURN;
  END IF;
  IF r IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hotel_rooms x WHERE x.hotel_id=_hotel AND x.number=r AND NOT x.archived) THEN RAISE EXCEPTION 'channel_room_unknown' USING ERRCODE='22023'; END IF;
  IF t IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hotel_rooms x WHERE x.hotel_id=_hotel AND x.type=t AND NOT x.archived) THEN RAISE EXCEPTION 'channel_room_unknown' USING ERRCODE='22023'; END IF;
  INSERT INTO public.suite_channel_maps(hotel_id,channel,kind,external_code,external_name,room_type,room_number) VALUES(_hotel,_channel,_kind,c,n,t,r)
    ON CONFLICT(hotel_id,channel,kind,external_code) DO UPDATE SET external_name=EXCLUDED.external_name, room_type=EXCLUDED.room_type, room_number=EXCLUDED.room_number, updated_at=now();
END $$;

-- Failed events go back to the queue, e.g. after fixing a mapping.
CREATE FUNCTION public.suite_channel_retry_events(_hotel uuid, _channel text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  PERFORM public.suite_channel_admin(_hotel);
  UPDATE public.suite_channel_events SET status='pending', attempts=0, next_attempt_at=now(), locked_until=NULL, processed_at=NULL
    WHERE hotel_id=_hotel AND channel=_channel AND status IN ('failed','dead');
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

-- Everything the hub screen shows, without any channel payload.
CREATE FUNCTION public.suite_channel_overview(_hotel uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.suite_channel_admin(_hotel);
  RETURN jsonb_build_object(
    'connections', COALESCE((SELECT jsonb_agg(jsonb_build_object('channel',c.channel,'environment',c.environment,'propertyId',c.property_id,'propertyName',c.property_name,
        'accessRequestedAt',c.access_requested_at,'credentialsReady',c.credentials_ready,'verifiedAt',c.verified_at,'lastSyncAt',c.last_sync_at,'lastError',c.last_error,'disconnectedAt',c.disconnected_at))
      FROM public.suite_channel_connections c WHERE c.hotel_id=_hotel), '[]'::jsonb),
    'maps', COALESCE((SELECT jsonb_agg(jsonb_build_object('channel',m.channel,'kind',m.kind,'externalCode',m.external_code,'externalName',m.external_name,'roomType',m.room_type,'roomNumber',m.room_number) ORDER BY m.kind DESC, m.external_code)
      FROM public.suite_channel_maps m WHERE m.hotel_id=_hotel), '[]'::jsonb),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('channel',e.channel,'status',e.status,'n',e.n)) FROM (SELECT channel,status,count(*)::int n FROM public.suite_channel_events WHERE hotel_id=_hotel GROUP BY 1,2) e), '[]'::jsonb),
    'recent', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'channel',e.channel,'kind',e.kind,'status',e.status,'attempts',e.attempts,'outcome',e.outcome,'lastError',e.last_error,'receivedAt',e.received_at,'processedAt',e.processed_at,'nextAttemptAt',e.next_attempt_at) ORDER BY e.id DESC)
      FROM (SELECT * FROM public.suite_channel_events WHERE hotel_id=_hotel ORDER BY id DESC LIMIT 20) e), '[]'::jsonb),
    'received', COALESCE((SELECT jsonb_agg(jsonb_build_object('channel',b.provider,'n',b.n)) FROM (SELECT provider,count(*)::int n FROM public.suite_provider_bookings WHERE hotel_id=_hotel GROUP BY 1) b), '[]'::jsonb),
    'rooms', COALESCE((SELECT jsonb_agg(jsonb_build_object('number',r.number,'type',r.type) ORDER BY r.number) FROM public.hotel_rooms r WHERE r.hotel_id=_hotel AND NOT r.archived), '[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION public.suite_channel_connect(uuid,text,text,text,text), public.suite_channel_disconnect(uuid,text), public.suite_channel_set_map(uuid,text,text,text,text,text,text),
  public.suite_channel_retry_events(uuid,text), public.suite_channel_overview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suite_channel_connect(uuid,text,text,text,text), public.suite_channel_disconnect(uuid,text), public.suite_channel_set_map(uuid,text,text,text,text,text,text),
  public.suite_channel_retry_events(uuid,text), public.suite_channel_overview(uuid) TO authenticated, service_role;

-- Server only: take due events without two workers ever holding the same one. A crashed worker's lock expires.
CREATE FUNCTION public.suite_claim_channel_events(_limit int)
RETURNS SETOF public.suite_channel_events LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.suite_channel_events e SET status='processing', attempts=e.attempts+1, locked_until=now()+interval '5 minutes'
  WHERE e.id IN (SELECT q.id FROM public.suite_channel_events q
    WHERE (q.status IN ('pending','failed') AND q.next_attempt_at<=now()) OR (q.status='processing' AND q.locked_until<now())
    ORDER BY q.id LIMIT LEAST(GREATEST(COALESCE(_limit,1),1),100) FOR UPDATE SKIP LOCKED)
  RETURNING e.*
$$;
CREATE FUNCTION public.suite_finish_channel_event(_id bigint, _status text, _outcome text, _error text, _retry_seconds int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h uuid; ch text;
BEGIN
  IF _status IS NULL OR _status NOT IN ('done','failed','dead') THEN RAISE EXCEPTION 'channel_invalid' USING ERRCODE='22023'; END IF;
  UPDATE public.suite_channel_events SET status=_status, outcome=_outcome, last_error=_error, locked_until=NULL,
      processed_at=CASE WHEN _status IN ('done','dead') THEN now() END, next_attempt_at=now()+make_interval(secs => GREATEST(COALESCE(_retry_seconds,0),0))
    WHERE id=_id AND status='processing' RETURNING hotel_id, channel INTO h, ch;
  IF h IS NULL THEN RETURN; END IF;
  UPDATE public.suite_channel_connections SET
      last_sync_at=CASE WHEN _status='done' THEN now() ELSE last_sync_at END,
      verified_at=CASE WHEN _status='done' THEN COALESCE(verified_at, now()) ELSE verified_at END,
      last_error=CASE WHEN _status='done' THEN NULL ELSE _error END, updated_at=now()
    WHERE hotel_id=h AND channel=ch AND disconnected_at IS NULL;
END $$;
REVOKE ALL ON FUNCTION public.suite_claim_channel_events(int), public.suite_finish_channel_event(bigint,text,text,text,int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.suite_claim_channel_events(int), public.suite_finish_channel_event(bigint,text,text,text,int) TO service_role;
