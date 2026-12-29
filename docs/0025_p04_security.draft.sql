-- P0.4 DRAFT. Apply only to disposable localhost PostgreSQL after 0024.
-- No row backfill, production deployment, commercial pricing or new administrator role.
CREATE OR REPLACE FUNCTION public.has_hotel_role(_hotel uuid, _uid uuid, _roles public.hotel_role[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT (auth.uid() IS NULL OR _uid=auth.uid()) AND EXISTS (
  SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND NOT h.archived AND (
   h.org_owner=_uid OR EXISTS (SELECT 1 FROM public.hotel_members m WHERE m.hotel_id=h.id AND m.user_id=_uid AND m.active AND m.role=ANY(_roles))));
$$;
CREATE OR REPLACE FUNCTION public.suite_can_access(_hotel uuid,_module text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS (SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND NOT h.archived AND (
  h.org_owner=auth.uid() OR EXISTS (SELECT 1 FROM public.hotel_members m WHERE m.hotel_id=h.id AND m.user_id=auth.uid() AND m.active
   AND _module=ANY(public.suite_role_modules(m.role)) AND (m.modules IS NULL OR _module=ANY(m.modules)))));
$$;
-- Owner may read its own archived hotel metadata to recover/unarchive it, not its operational children.
ALTER POLICY hotels_read ON public.hotels USING (org_owner=(select auth.uid()) OR public.is_hotel_member(id,(select auth.uid())));
ALTER POLICY hotels_update ON public.hotels USING (org_owner=(select auth.uid()) OR public.has_hotel_role(id,(select auth.uid()),ARRAY['owner','director']::public.hotel_role[]))
 WITH CHECK (org_owner=(select auth.uid()) OR public.has_hotel_role(id,(select auth.uid()),ARRAY['owner','director']::public.hotel_role[]));
-- Ordinary reservations reads are limited to authorized reservations users. The loader supplies only occupancy to other roles.
ALTER POLICY operational_read ON public.hotel_reservations USING (public.suite_can_access(hotel_id,'reservas'));
CREATE OR REPLACE FUNCTION public.suite_load_operations(_hotel uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE full_guests boolean; full_reservations boolean;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_hotel_member(_hotel,auth.uid()) THEN RAISE EXCEPTION 'Hotel access denied' USING ERRCODE='42501'; END IF;
 full_guests=public.has_hotel_role(_hotel,auth.uid(),ARRAY['owner','director','reception']::public.hotel_role[]) AND
  (public.suite_can_access(_hotel,'huespedes') OR public.suite_can_access(_hotel,'reservas'));
 full_reservations=public.suite_can_access(_hotel,'reservas');
 RETURN jsonb_build_object(
  'guests',CASE WHEN full_guests THEN (SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_guests WHERE hotel_id=_hotel) ELSE '[]'::jsonb END,
  'reservations',(SELECT COALESCE(jsonb_agg(CASE WHEN full_reservations THEN data ELSE
   (SELECT jsonb_object_agg(key,value) FROM jsonb_each(data) WHERE key=ANY(ARRAY['id','room','inDay','outDay','checkInDate','checkOutDate','status','stay','eta'])) END ORDER BY id),'[]'::jsonb) FROM public.hotel_reservations WHERE hotel_id=_hotel),
  'tasks',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_tasks WHERE hotel_id=_hotel),
  'incidents',(SELECT COALESCE(jsonb_agg(data ORDER BY updated_at DESC,id),'[]'::jsonb) FROM public.hotel_incidents WHERE hotel_id=_hotel),
  'room_operations',(SELECT COALESCE(jsonb_agg(data ORDER BY id),'[]'::jsonb) FROM public.hotel_room_operations WHERE hotel_id=_hotel));
END $$;
-- A closed stay has no reopening command today. Never accept a direct state rewrite, including API writes.
CREATE FUNCTION public.suite_closed_stay_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF OLD.data->>'stay'='finished' AND NEW.data->>'stay' IS DISTINCT FROM 'finished' THEN
  RAISE EXCEPTION 'Closed stays cannot be reopened by an edit' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_closed_stay_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER closed_stay_guard BEFORE UPDATE ON public.hotel_reservations FOR EACH ROW EXECUTE FUNCTION public.suite_closed_stay_guard();
-- Do not trust an editable transaction flag. Acceptance must be performed by the invited identity,
-- with matching verified email, live invitation, role and hotel. Creator membership remains valid.
-- Only SECURITY DEFINER invite acceptance / world synchronization may insert membership.
-- A matching email alone must not let the invitee skip the token or its single-use consumption.
REVOKE INSERT ON public.hotel_members FROM authenticated;
CREATE FUNCTION public.suite_member_invitation_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF TG_OP='UPDATE' AND (NEW.hotel_id,NEW.user_id) IS DISTINCT FROM (OLD.hotel_id,OLD.user_id) THEN
  RAISE EXCEPTION 'Membership identity is immutable' USING ERRCODE='42501';
 END IF;
 IF auth.uid() IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' AND NOT EXISTS (SELECT 1 FROM public.hotels h WHERE h.id=NEW.hotel_id AND h.org_owner=NEW.user_id AND NEW.role='owner' AND auth.uid()=NEW.user_id) THEN
  IF auth.uid()<>NEW.user_id OR NOT EXISTS (SELECT 1 FROM public.hotel_invites i JOIN public.hotels h ON h.id=i.hotel_id
   WHERE i.hotel_id=NEW.hotel_id AND NOT h.archived AND i.email=lower(auth.jwt()->>'email') AND i.role=NEW.role
    AND i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at>now()) THEN
   RAISE EXCEPTION 'Membership requires acceptance by the invited account' USING ERRCODE='42501';
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.suite_member_invitation_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER member_invitation_guard BEFORE INSERT OR UPDATE ON public.hotel_members FOR EACH ROW EXECUTE FUNCTION public.suite_member_invitation_guard();
-- Recover mapping-dependent events on retry; successful/rejected events remain immutable replays.
CREATE OR REPLACE FUNCTION public.suite_api_claim_event(_integration uuid,_event_id text,_event_type text,_payload_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE h uuid; new_id uuid; existing public.suite_api_events%ROWTYPE;
BEGIN
 SELECT i.hotel_id INTO h FROM public.suite_api_integrations i JOIN public.hotels x ON x.id=i.hotel_id AND NOT x.archived WHERE i.id=_integration AND i.status='active';
 IF h IS NULL OR _event_id IS NULL OR length(_event_id)>160 OR _payload_hash IS NULL OR _payload_hash !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid API event'; END IF;
 INSERT INTO public.suite_api_events(integration_id,hotel_id,event_id,event_type,direction,status,payload_hash)
 VALUES(_integration,h,_event_id,_event_type,'inbound','processing',_payload_hash) ON CONFLICT(integration_id,event_id) DO NOTHING RETURNING id INTO new_id;
 IF new_id IS NOT NULL THEN RETURN jsonb_build_object('kind','claimed'); END IF;
 SELECT * INTO existing FROM public.suite_api_events WHERE integration_id=_integration AND event_id=_event_id FOR UPDATE;
 IF existing.payload_hash<>_payload_hash OR existing.event_type<>_event_type THEN RETURN jsonb_build_object('kind','conflict'); END IF;
 IF existing.status='processing' AND existing.received_at>now()-interval '5 minutes' THEN RETURN jsonb_build_object('kind','busy'); END IF;
 IF existing.status NOT IN ('processing','pending') THEN RETURN jsonb_build_object('kind','replay','response',existing.response,'httpStatus',existing.http_status); END IF;
 UPDATE public.suite_api_events SET status='processing',received_at=now(),processed_at=NULL,attempts=attempts+1 WHERE id=existing.id;
 RETURN jsonb_build_object('kind','claimed');
END $$;
