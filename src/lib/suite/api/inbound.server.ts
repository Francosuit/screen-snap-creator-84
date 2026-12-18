import type { SupabaseClient } from '@supabase/supabase-js';
import type { Json } from '@/integrations/supabase/types';
import type { Guest } from '../data';
import { hotelTime, hotelToday, resolveTimeZone } from '../clock';
import { channelRevision } from './distribution';
import type { ChannelRevision } from './distribution';
import { externalIds, planRevision } from './inbound';
import type { ExternalReservation, IgnoreReason, InboundAction, InboundBinding, PlanRoom, RejectReason } from './inbound';

export type InboundOutcome =
  | { status: 'applied'; action: InboundAction; reservationId: string; room: string; revisionId: number; bookingCode: string }
  | { status: 'duplicate'; reservationId: string; revisionId: number; bookingCode: string }
  | { status: 'ignored'; reason: IgnoreReason; reservationId: string; revisionId: number; bookingCode: string }
  | { status: 'rejected'; reason: RejectReason | 'hotel_mismatch' | 'write_conflict'; reservationId: string; revisionId: number; bookingCode: string };

export interface InboundHotel { id: string; organizationId: string; timezone: string }
export interface InboundSnapshot { reservations: ExternalReservation[]; rooms: PlanRoom[]; guest: Guest | null; version: number | null }
export interface InboundStore {
  hotel(hotelId: string): Promise<InboundHotel | null>;
  load(hotelId: string, reservationId: string, guestId: string): Promise<InboundSnapshot>;
  /** ONE transaction for guest + reservation + external mapping + processed revision, for every provider.
   * Insert when expectedVersion is null, otherwise compare-and-set on the row version. Any failure persists nothing. */
  apply(binding: InboundBinding, guest: Guest, reservation: ExternalReservation, expectedVersion: number | null): Promise<'applied' | 'conflict' | 'duplicate' | 'overlap'>;
  /** Last feed revision durably processed for this binding (0 = never). */
  cursor(binding: InboundBinding): Promise<number>;
  /** Monotonic: never moves backwards. Returns the stored value. */
  advanceCursor(binding: InboundBinding, revisionId: number): Promise<number>;
  read(hotelId: string, reservationId: string): Promise<ExternalReservation | null>;
  log(hotelId: string, binding: InboundBinding, outcome: InboundOutcome, revisionType: string): Promise<void>;
}

/** Receive → validate → map → persist → durable read-back. Every outcome is logged without guest data. */
export async function receiveRevision(store: InboundStore, binding: InboundBinding, input: unknown, now: Date): Promise<InboundOutcome> {
  const parsed = channelRevision.safeParse(input);
  const code = parsed.success ? parsed.data.booking_code : 'desconocida';
  const revisionId = parsed.success ? parsed.data.id : 0;
  const { reservationId, guestId } = externalIds(code, binding.provider);
  const base = { reservationId, revisionId, bookingCode: code };
  const finish = async (o: InboundOutcome) => { await store.log(binding.hotelId, binding, o, parsed.success ? parsed.data.revision_type : 'invalid'); return o; };
  const hotel = await store.hotel(binding.hotelId);
  if (!hotel || hotel.organizationId !== binding.organizationId) return finish({ status: 'rejected', reason: 'hotel_mismatch', ...base });
  const tz = resolveTimeZone(hotel.timezone);
  for (let attempt = 0; attempt < 2; attempt++) {
    const snap = await store.load(binding.hotelId, reservationId, guestId);
    const plan = planRevision(input, binding, { reservations: snap.reservations, rooms: snap.rooms, guest: snap.guest, today: hotelToday('real', tz, now).offset, nowIso: now.toISOString(), time: hotelTime(tz, now) });
    if (plan.kind === 'duplicate') return finish({ status: 'duplicate', ...base });
    if (plan.kind === 'ignored') return finish({ status: 'ignored', reason: plan.reason, ...base });
    if (plan.kind === 'rejected') return finish({ status: 'rejected', reason: plan.reason, ...base });
    const applied = await store.apply(binding, plan.guest, plan.reservation, snap.version);
    if (applied === 'duplicate') return finish({ status: 'duplicate', ...base });
    if (applied === 'conflict') continue;
    if (applied === 'overlap') return finish({ status: 'rejected', reason: 'no_room_available', ...base });
    const stored = await store.read(binding.hotelId, reservationId);
    if (!stored?.external || stored.external.revisionId < revisionId) throw new Error('Inbound read-back failed');
    return finish({ status: 'applied', action: plan.action, room: stored.room, ...base });
  }
  return finish({ status: 'rejected', reason: 'write_conflict', ...base });
}

/** What the feed reader needs from a channel adapter: read revisions after a position, confirm one. */
export interface FeedClient {
  feed(token: string, propertyId: string, input: unknown): Promise<{ booking_revisions: ChannelRevision[]; next_cursor: number }>;
  acknowledge(token: string, revisionId: number): Promise<void>;
}
export interface FeedPull {
  processed: number; acknowledged: number; cursor: number;
  /** First revision the PMS refused. It stays unacknowledged and the cursor stays before it, so it returns after a fix. */
  blocked: { revisionId: number; reason: string } | null;
  /** True when the page budget ran out with revisions still waiting. */
  more: boolean;
}

/** Feed is the truth: resume from the durable cursor, persist → read back → ACK → advance, one revision at a time.
 * A crash anywhere repeats at most the current revision, which is then a harmless duplicate. */
export async function pullBookingFeed(store: InboundStore, binding: InboundBinding, client: FeedClient, token: string, options: { limit?: number; maxPages?: number; now?: () => Date } = {}): Promise<FeedPull> {
  const limit = options.limit ?? 50, maxPages = options.maxPages ?? 10, now = options.now ?? (() => new Date());
  let cursor = await store.cursor(binding);
  const result: FeedPull = { processed: 0, acknowledged: 0, cursor, blocked: null, more: false };
  for (let pageNo = 0; pageNo < maxPages; pageNo++) {
    const page = await client.feed(token, binding.propertyId, { since: cursor, limit });
    for (const revision of page.booking_revisions) {
      const outcome = await receiveRevision(store, binding, revision, now());
      result.processed++;
      if (outcome.status === 'rejected') { result.blocked = { revisionId: revision.id, reason: outcome.reason }; return result; }
      if (outcome.status !== 'ignored') {
        const stored = await store.read(binding.hotelId, outcome.reservationId);
        if (!stored?.external || stored.external.revisionId < revision.id) throw new Error('Inbound read-back failed');
      }
      await client.acknowledge(token, revision.id);
      result.acknowledged++;
      result.cursor = cursor = await store.advanceCursor(binding, revision.id);
    }
    if (page.next_cursor > cursor) result.cursor = cursor = await store.advanceCursor(binding, page.next_cursor);
    if (page.booking_revisions.length < limit) return result;
  }
  result.more = true;
  return result;
}

/** Every reservation of the hotel, read in stable pages: occupancy checks must never miss a row
 * because a single response was capped. Advances by the rows actually received. */
async function allReservations(admin: SupabaseClient, hotelId: string): Promise<ExternalReservation[]> {
  const rows: ExternalReservation[] = [];
  for (;;) {
    const { data, error } = await admin.from('hotel_reservations').select('id,data').eq('hotel_id', hotelId).order('id', { ascending: true }).range(rows.length, rows.length + 999);
    if (error) throw new Error('inbound load failed');
    if (!data.length) return rows;
    for (const row of data) rows.push(row.data as unknown as ExternalReservation);
  }
}

export function supabaseInboundStore(admin: SupabaseClient, atomicIntegrationId?: string): InboundStore {
  return {
    async apply(binding, guest, reservation, expectedVersion) {
      const payload = { _expected_version: expectedVersion, _guest: guest as unknown as Json, _reservation: reservation as unknown as Json };
      if (binding.provider === 'suite' && !atomicIntegrationId) throw new Error('Atomic inbound integration is not configured');
      const { data, error } = binding.provider === 'suite'
        ? await admin.rpc('suite_apply_api_reservation', { _integration: atomicIntegrationId, ...payload })
        : await admin.rpc('suite_apply_provider_reservation', { _hotel: binding.hotelId, _organization: binding.organizationId, _provider: binding.provider, _environment: binding.environment, _property: binding.propertyId, ...payload });
      if (error) {
        if (error.code === '23P01' || /overlap/i.test(error.message)) return 'overlap';
        throw new Error('atomic reservation write failed');
      }
      const status = (data as { status?: unknown } | null)?.status;
      return status === 'applied' || status === 'duplicate' || status === 'conflict' || status === 'overlap' ? status : 'conflict';
    },
    async hotel(hotelId) {
      const { data, error } = await admin.from('hotels').select('id,org_owner,timezone').eq('id', hotelId).eq('archived', false).maybeSingle();
      if (error) throw new Error('hotel read failed');
      return data ? { id: data.id, organizationId: data.org_owner, timezone: resolveTimeZone(data.timezone) } : null;
    },
    async load(hotelId, reservationId, guestId) {
      const [reservations, version, rooms, ops, guest] = await Promise.all([
        allReservations(admin, hotelId),
        admin.from('hotel_reservations').select('version').eq('hotel_id', hotelId).eq('id', reservationId).maybeSingle(),
        admin.from('hotel_rooms').select('number,type,rate,capacity').eq('hotel_id', hotelId).eq('archived', false),
        admin.from('hotel_room_operations').select('id,data').eq('hotel_id', hotelId),
        admin.from('hotel_guests').select('data').eq('hotel_id', hotelId).eq('id', guestId).maybeSingle(),
      ]);
      if (version.error || rooms.error || ops.error || guest.error) throw new Error('inbound load failed');
      const oos = new Set(ops.data.filter(o => (o.data as { oos?: unknown })?.oos === true).map(o => o.id));
      return {
        reservations,
        rooms: rooms.data.map(r => ({ number: r.number, type: r.type, rate: Number(r.rate), capacity: r.capacity ?? undefined, oos: oos.has(r.number) })),
        guest: (guest.data?.data as unknown as Guest | undefined) ?? null,
        version: version.data ? Number(version.data.version) : null,
      };
    },
    async cursor(binding) {
      const { data, error } = await admin.from('suite_provider_cursors').select('hotel_id,last_revision').eq('provider', binding.provider).eq('environment', binding.environment).eq('property_id', binding.propertyId).maybeSingle();
      if (error || (data && data.hotel_id !== binding.hotelId)) throw new Error('feed cursor read failed');
      return data ? Number(data.last_revision) : 0;
    },
    async advanceCursor(binding, revisionId) {
      const { data, error } = await admin.rpc('suite_advance_provider_cursor', { _hotel: binding.hotelId, _organization: binding.organizationId, _provider: binding.provider, _environment: binding.environment, _property: binding.propertyId, _revision: revisionId });
      if (error || typeof data !== 'number') throw new Error('feed cursor write failed');
      return data;
    },
    async read(hotelId, reservationId) {
      const { data, error } = await admin.from('hotel_reservations').select('data').eq('hotel_id', hotelId).eq('id', reservationId).maybeSingle();
      if (error) throw new Error('read-back failed');
      return (data?.data as unknown as ExternalReservation | undefined) ?? null;
    },
    async log(hotelId, binding, o, revisionType) {
      const after = { provider: binding.provider, environment: binding.environment, propertyId: binding.propertyId, revisionType, ...o };
      const entity = binding.provider === 'suite' ? 'suite_api_sync' : 'channel_sync';
      const { error } = await admin.from('audit_log').insert({ hotel_id: hotelId, entity, entity_key: String(o.revisionId), action: o.status, after: after as unknown as Json });
      if (error) throw new Error('sync log write failed');
    },
  };
}
