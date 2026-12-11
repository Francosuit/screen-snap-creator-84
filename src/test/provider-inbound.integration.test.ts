import { readdirSync, readFileSync } from 'node:fs';
import postgres from 'postgres';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { pullBookingFeed, receiveRevision } from '../lib/suite/api/inbound.server';
import type { FeedClient, InboundStore } from '../lib/suite/api/inbound.server';
import type { ExternalReservation, InboundBinding } from '../lib/suite/api/inbound';
import type { Guest } from '../lib/suite/data';

// Real PostgreSQL, real SQL of the migration, disposable LOCAL database only. Never a Cloud URL.
const connection = process.env['PROVIDER_TEST_DATABASE_URL'];
if (connection) {
  const url = new URL(connection);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/suite_provider_test') throw new Error('Provider tests require the disposable LOCAL suite_provider_test database');
}
const suite = connection ? describe : describe.skip;
const migration = readdirSync('drizzle/migrations').filter(f => /^00(18|19|20)_.*\.sql$/.test(f)).sort().map(f => readFileSync(`drizzle/migrations/${f}`, 'utf8')).join('\n');

const ORG_A = '00000000-0000-4000-8000-0000000000a1', ORG_B = '00000000-0000-4000-8000-0000000000b1';
const HOTEL_A = '00000000-0000-4000-8000-0000000000a2', HOTEL_B = '00000000-0000-4000-8000-0000000000b2';
const NOW = new Date('2026-11-28T10:00:00Z');
const binding: InboundBinding = { hotelId: HOTEL_A, organizationId: ORG_A, propertyId: 'prop-a', provider: 'booking', environment: 'staging', roomTypes: { 'DBL-STD': 'Doble Estándar' } };
const bindingB: InboundBinding = { ...binding, hotelId: HOTEL_B, organizationId: ORG_B };
function rev(id: number, type: string, code = 'BK-1', over: Record<string, unknown> = {}) {
  return { id, booking_code: code, property_id: 'prop-a', revision_type: type, created_at: '2026-11-28T09:00:00Z',
    payload: { status: type === 'cancelled' ? 'CANCELLED' : 'CREATED', checkin_date: '2026-12-01', checkout_date: '2026-12-03', total_amount: 240, currency: 'EUR', bs_ota_code: 'BDC', client: { name: 'Ana Test', email: 'a@t.invalid' }, booking_items: [{ room_id: 1, ext_room_id: 'DBL-STD', num_adults: 2 }], ...over } };
}

// Faithful subset of the live schema the migration depends on (same guard trigger text as production).
const fixture = `
DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS auth CASCADE; CREATE SCHEMA public; CREATE SCHEMA auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role BYPASSRLS; END IF;
END $$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE TYPE public.hotel_role AS ENUM ('owner','director','reception','housekeeping','maintenance','revenue');
CREATE TABLE public.hotels(id uuid PRIMARY KEY, org_owner uuid NOT NULL, archived boolean NOT NULL DEFAULT false);
CREATE TABLE public.hotel_rooms(hotel_id uuid NOT NULL REFERENCES public.hotels(id), number text NOT NULL, type text NOT NULL, rate numeric NOT NULL, capacity int, archived boolean NOT NULL DEFAULT false, PRIMARY KEY(hotel_id, number));
CREATE TABLE public.hotel_guests(hotel_id uuid NOT NULL REFERENCES public.hotels(id), id text NOT NULL, data jsonb NOT NULL, version bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, PRIMARY KEY(hotel_id,id));
CREATE TABLE public.hotel_reservations(hotel_id uuid NOT NULL REFERENCES public.hotels(id), id text NOT NULL, data jsonb NOT NULL, version bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, guest_id text GENERATED ALWAYS AS (data->>'guestId') STORED, PRIMARY KEY(hotel_id,id), FOREIGN KEY(hotel_id,guest_id) REFERENCES public.hotel_guests(hotel_id,id));
CREATE FUNCTION public.has_hotel_role(_hotel uuid,_uid uuid,_roles public.hotel_role[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND h.org_owner=_uid) $$;
CREATE FUNCTION public.suite_can_access(_hotel uuid,_module text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT EXISTS(SELECT 1 FROM public.hotels h WHERE h.id=_hotel AND h.org_owner=auth.uid()) $$;
CREATE FUNCTION public.suite_operational_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE room_number text;
BEGIN
IF auth.uid() IS NOT NULL AND current_setting('suite.operation_batch',true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'Use atomic operation command' USING ERRCODE='42501'; END IF;
IF jsonb_typeof(NEW.data)<>'object' OR NEW.id='' THEN RAISE EXCEPTION 'Invalid operational record'; END IF;
IF NEW.data->>'id' IS DISTINCT FROM NEW.id THEN RAISE EXCEPTION 'Invalid entity identity'; END IF; room_number=NEW.data->>'room';
IF room_number IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.hotel_rooms WHERE hotel_id=NEW.hotel_id AND number=room_number AND NOT archived) THEN RAISE EXCEPTION 'Room not found'; END IF;
IF TG_TABLE_NAME='hotel_guests' AND COALESCE(trim(NEW.data->>'name'),'')='' THEN RAISE EXCEPTION 'Guest name required'; END IF;
IF TG_TABLE_NAME='hotel_reservations' THEN
IF COALESCE(NEW.data->>'status','') NOT IN ('confirmed','cancelled','noshow') OR COALESCE(NEW.data->>'stay','') NOT IN ('none','inhouse','finished') OR COALESCE((NEW.data->>'pax')::int,0)<1 OR COALESCE((NEW.data->>'amount')::numeric,-1)<0 OR NEW.data->>'guestId' IS NULL OR room_number IS NULL OR NEW.data->>'inDay' IS NULL OR NEW.data->>'outDay' IS NULL THEN RAISE EXCEPTION 'Invalid reservation'; END IF;
IF NEW.data->>'stay'<>'finished' AND (NEW.data->>'outDay')::int <= (NEW.data->>'inDay')::int THEN RAISE EXCEPTION 'Checkout must follow checkin'; END IF;
PERFORM pg_advisory_xact_lock(hashtextextended(NEW.hotel_id::text,0));
IF NEW.data->>'status'='confirmed' AND NEW.data->>'stay'<>'finished' AND EXISTS(SELECT 1 FROM public.hotel_reservations r WHERE r.hotel_id=NEW.hotel_id AND r.id<>NEW.id AND r.data->>'room'=room_number AND r.data->>'status'='confirmed' AND r.data->>'stay'<>'finished' AND (r.data->>'inDay')::int<(NEW.data->>'outDay')::int AND (NEW.data->>'inDay')::int<(r.data->>'outDay')::int) THEN RAISE EXCEPTION 'Reservation overlaps another stay' USING ERRCODE='23P01'; END IF; END IF;
NEW.version=CASE WHEN TG_OP='UPDATE' THEN OLD.version+1 ELSE 1 END; NEW.updated_by=auth.uid(); NEW.updated_at=now(); RETURN NEW;
END $$;
CREATE TRIGGER operational_guard BEFORE INSERT OR UPDATE ON public.hotel_guests FOR EACH ROW EXECUTE FUNCTION public.suite_operational_guard();
CREATE TRIGGER operational_guard BEFORE INSERT OR UPDATE ON public.hotel_reservations FOR EACH ROW EXECUTE FUNCTION public.suite_operational_guard();
INSERT INTO public.hotels(id,org_owner) VALUES('${HOTEL_A}','${ORG_A}'),('${HOTEL_B}','${ORG_B}');
INSERT INTO public.hotel_rooms(hotel_id,number,type,rate,capacity) VALUES('${HOTEL_A}','101','Doble Estándar',120,2),('${HOTEL_B}','101','Doble Estándar',120,2);
`;

suite('reservas externas: transacción única y cursor durable (PostgreSQL real, aislado)', () => {
  let db: postgres.Sql;
  const count = async (table: string) => Number((await db.unsafe(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.['n']);
  const snapshot = async () => ({ guests: await count('hotel_guests'), reservations: await count('hotel_reservations'), bookings: await count('suite_provider_bookings'), revisions: await count('suite_provider_revisions') });
  const call = (b: InboundBinding, expected: number | null, guest: unknown, reservation: unknown) =>
    db`SELECT public.suite_apply_provider_reservation(${b.hotelId}, ${b.organizationId}, ${b.provider}, ${b.environment}, ${b.propertyId}, ${expected}, ${db.json(guest as never)}, ${db.json(reservation as never)}) AS r`;
  function store(): InboundStore {
    return {
      async hotel(id) { const r = (await db`SELECT id, org_owner FROM public.hotels WHERE id=${id} AND NOT archived`)[0]; return r ? { id: r['id'] as string, organizationId: r['org_owner'] as string, timezone: 'Europe/Madrid' } : null; },
      async load(h, rid, gid) {
        const res = await db`SELECT id, data, version FROM public.hotel_reservations WHERE hotel_id=${h}`;
        const rooms = await db`SELECT number, type, rate, capacity FROM public.hotel_rooms WHERE hotel_id=${h} AND NOT archived`;
        const guest = (await db`SELECT data FROM public.hotel_guests WHERE hotel_id=${h} AND id=${gid}`)[0];
        const current = res.find(r => r['id'] === rid);
        return { reservations: res.map(r => r['data'] as ExternalReservation), rooms: rooms.map(r => ({ number: r['number'] as string, type: r['type'] as string, rate: Number(r['rate']), capacity: r['capacity'] as number, oos: false })), guest: (guest?.['data'] as Guest | undefined) ?? null, version: current ? Number(current['version']) : null };
      },
      async apply(b, guest, reservation, expected) { return ((await call(b, expected, guest, reservation))[0]?.['r'] as { status: 'applied' | 'conflict' | 'duplicate' | 'overlap' }).status; },
      async read(h, id) { return ((await db`SELECT data FROM public.hotel_reservations WHERE hotel_id=${h} AND id=${id}`)[0]?.['data'] as ExternalReservation | undefined) ?? null; },
      async log() {},
      async cursor(b) { return Number((await db`SELECT last_revision FROM public.suite_provider_cursors WHERE provider=${b.provider} AND environment=${b.environment} AND property_id=${b.propertyId}`)[0]?.['last_revision'] ?? 0); },
      async advanceCursor(b, revision) { return Number((await db`SELECT public.suite_advance_provider_cursor(${b.hotelId}, ${b.organizationId}, ${b.provider}, ${b.environment}, ${b.propertyId}, ${revision}) AS c`)[0]?.['c']); },
    };
  }
  beforeAll(async () => {
    db = postgres(connection!, { max: 4, ssl: false, onnotice: () => {} });
    await db.unsafe(fixture);
    await db.unsafe(migration);
  });
  afterAll(async () => { await db?.end(); });
  const reset = () => db.unsafe('DELETE FROM public.suite_provider_revisions; DELETE FROM public.suite_provider_bookings; DELETE FROM public.suite_provider_cursors; DELETE FROM public.hotel_reservations; DELETE FROM public.hotel_guests;');

  it('crea huésped, reserva, mapeo y revisión juntos; repetidos y antiguos no cambian nada; modifica y cancela la misma fila', async () => {
    await reset(); const s = store();
    expect(await receiveRevision(s, binding, rev(10, 'created'), NOW)).toMatchObject({ status: 'applied', action: 'created', room: '101' });
    expect(await snapshot()).toEqual({ guests: 1, reservations: 1, bookings: 1, revisions: 1 });
    expect(await receiveRevision(s, binding, rev(10, 'created'), NOW)).toMatchObject({ status: 'duplicate' });
    expect(await receiveRevision(s, binding, rev(11, 'modified', 'BK-1', { checkout_date: '2026-12-05', total_amount: 480 }), NOW)).toMatchObject({ status: 'applied', action: 'modified' });
    expect(await receiveRevision(s, binding, rev(10, 'created'), NOW)).toMatchObject({ status: 'duplicate' });
    expect(await receiveRevision(s, binding, rev(12, 'cancelled'), NOW)).toMatchObject({ status: 'applied', action: 'cancelled' });
    expect(await snapshot()).toEqual({ guests: 1, reservations: 1, bookings: 1, revisions: 3 });
    const row = (await db`SELECT id, version, data FROM public.hotel_reservations`)[0]!;
    expect(row['id']).toBe('C-booking-BK-1'); expect(Number(row['version'])).toBe(3);
    expect(row['data']).toMatchObject({ status: 'cancelled', checkOutDate: '2026-12-05', amount: 480 });
    expect((await db`SELECT reservation_id, revision_id::int AS revision_id, hotel_id FROM public.suite_provider_bookings`)[0]).toMatchObject({ reservation_id: 'C-booking-BK-1', revision_id: 12, hotel_id: HOTEL_A });
  });

  it('si falla la reserva no queda el huésped; si falla el último paso no queda nada', async () => {
    await reset();
    const guest = { id: 'gc-booking-BK-2', name: 'Ana Test' };
    const reservation = (room: string, revisionId: number) => ({ id: 'C-booking-BK-2', guestId: 'gc-booking-BK-2', room, inDay: 10, outDay: 12, pax: 2, amount: 240, status: 'confirmed', stay: 'none', external: { provider: 'booking', environment: 'staging', propertyId: 'prop-a', bookingCode: 'BK-2', revisionId, revisionType: 'created' } });
    await expect(call(binding, null, guest, reservation('999', 20))).rejects.toThrow(/Room not found/);
    expect(await snapshot()).toEqual({ guests: 0, reservations: 0, bookings: 0, revisions: 0 });
    // The processed-revision ledger is the LAST write: make it collide and check the three earlier writes vanish.
    await db`INSERT INTO public.suite_provider_revisions(provider,environment,property_id,revision_id,hotel_id,booking_code,reservation_id,revision_type) VALUES('booking','staging','prop-a',21,${HOTEL_A},'OTRA','C-booking-OTRA','created')`;
    await expect(call(binding, null, guest, reservation('101', 21))).rejects.toThrow(/duplicate key/);
    expect(await snapshot()).toEqual({ guests: 0, reservations: 0, bookings: 0, revisions: 1 });
  });

  it('dos entregas simultáneas de la misma reserva dejan una sola fila; dos reservas para la misma habitación no se sobrevenden', async () => {
    await reset(); const s = store();
    const same = await Promise.all([receiveRevision(s, binding, rev(30, 'created'), NOW), receiveRevision(s, binding, rev(30, 'created'), NOW)]);
    expect(same.map(o => o.status).sort()).toEqual(['applied', 'duplicate']);
    expect(await snapshot()).toEqual({ guests: 1, reservations: 1, bookings: 1, revisions: 1 });
    await reset();
    const rival = await Promise.all([receiveRevision(s, binding, rev(31, 'created', 'BK-X'), NOW), receiveRevision(s, binding, rev(32, 'created', 'BK-Y'), NOW)]);
    expect(rival.map(o => o.status).sort()).toEqual(['applied', 'rejected']);
    expect(rival.find(o => o.status === 'rejected')).toMatchObject({ reason: 'no_room_available' });
    expect(await snapshot()).toEqual({ guests: 1, reservations: 1, bookings: 1, revisions: 1 });
  });

  it('aísla hoteles y organizaciones y solo el servidor puede escribir', async () => {
    await reset(); const s = store();
    await receiveRevision(s, binding, rev(40, 'created'), NOW);
    const guest = { id: 'gc-booking-BK-9', name: 'Otro' };
    const reservation = { id: 'C-booking-BK-9', guestId: 'gc-booking-BK-9', room: '101', inDay: 20, outDay: 22, pax: 1, amount: 1, status: 'confirmed', stay: 'none', external: { provider: 'booking', environment: 'staging', propertyId: 'prop-a', bookingCode: 'BK-9', revisionId: 41, revisionType: 'created' } };
    await expect(call(bindingB, null, guest, reservation)).rejects.toThrow(/another hotel/);                                   // property already feeds hotel A
    await expect(call({ ...binding, organizationId: ORG_B }, null, guest, reservation)).rejects.toThrow(/not authorized/);      // hotel does not belong to that organization
    await expect(call({ ...binding, provider: 'suite' }, null, guest, reservation)).rejects.toThrow(/not supported/);
    // Only Suite's own direct channels are accepted: a retired intermediary or an unknown name never writes.
    for (const provider of ['quendoo', 'channex']) await expect(call({ ...binding, provider: provider as never }, null, guest, reservation)).rejects.toThrow(/not supported/);
    // The channel is part of the reservation id: another channel cannot reuse this channel's id.
    await expect(call({ ...binding, provider: 'expedia', propertyId: 'prop-e' }, null, guest, { ...reservation, external: { ...reservation.external, provider: 'expedia', propertyId: 'prop-e' } })).rejects.toThrow(/scope/);
    await expect(call(binding, null, guest, { ...reservation, external: { ...reservation.external, propertyId: 'prop-b' } })).rejects.toThrow(/scope/);
    await expect(db`SELECT public.suite_advance_provider_cursor(${HOTEL_B}, ${ORG_B}, 'booking', 'staging', 'prop-a', 5)`).rejects.toThrow(/another hotel/);
    expect(await count('hotel_reservations')).toBe(1);
    for (const role of ['anon', 'authenticated']) {
      await expect(db.begin(async sql => { await sql.unsafe(`SET LOCAL ROLE ${role}`); await sql`SELECT public.suite_advance_provider_cursor(${HOTEL_A}, ${ORG_A}, 'booking', 'staging', 'prop-a', 5)`; })).rejects.toThrow(/permission denied/);
      await expect(db.begin(async sql => { await sql.unsafe(`SET LOCAL ROLE ${role}`); await sql`INSERT INTO public.suite_provider_cursors(provider,environment,property_id,hotel_id) VALUES('booking','staging','x',${HOTEL_A})`; })).rejects.toThrow(/permission denied/);
    }
    const visible = (owner: string) => db.begin(async sql => { await sql.unsafe(`SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='${owner}'`); return (await sql`SELECT count(*)::int AS n FROM public.suite_provider_bookings`)[0]?.['n']; });
    expect(await visible(ORG_A)).toBe(1);
    expect(await visible(ORG_B)).toBe(0);
  });

  it('el cursor solo avanza, sobrevive a una caída y no pasa de una revisión rechazada', async () => {
    await reset(); const s = store();
    expect(await s.advanceCursor(binding, 7)).toBe(7);
    expect(await s.advanceCursor(binding, 3)).toBe(7);
    await reset();
    const revisions = [rev(50, 'created', 'BK-A'), rev(51, 'created', 'BK-B', { checkin_date: '2026-12-10', checkout_date: '2026-12-12' }), rev(52, 'created', 'BK-C', { checkin_date: '2026-12-10', checkout_date: '2026-12-12' })];
    const acked: number[] = []; const asked: number[] = []; let failAck = true;
    const client: FeedClient = {
      async feed(_t, _p, input) { const since = (input as { since: number }).since; asked.push(since); const list = revisions.filter(r => r.id > since); return { booking_revisions: list as never, next_cursor: list.at(-1)?.id ?? since }; },
      async acknowledge(_t, id) { if (id === 51 && failAck) { failAck = false; throw new Error('network down'); } acked.push(id); },
    };
    await expect(pullBookingFeed(s, binding, client, 't', { now: () => NOW })).rejects.toThrow('network down'); // crash after saving 51, before its ACK
    expect(await s.cursor(binding)).toBe(50);
    const resumed = await pullBookingFeed(s, binding, client, 't', { now: () => NOW });
    expect(asked).toEqual([0, 50]);                       // resumes where it stopped, not from the beginning
    expect(resumed).toMatchObject({ acknowledged: 1, cursor: 51, blocked: { revisionId: 52, reason: 'no_room_available' } });
    expect(acked).toEqual([50, 51]);                      // the refused revision is never acknowledged
    expect(await s.cursor(binding)).toBe(51);
    expect(await snapshot()).toEqual({ guests: 2, reservations: 2, bookings: 2, revisions: 2 });
  });
});
