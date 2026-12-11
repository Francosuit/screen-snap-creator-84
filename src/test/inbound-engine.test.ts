import { describe, expect, it } from 'vitest';
import { planRevision } from '../lib/suite/api/inbound';
import type { ExternalReservation, InboundBinding, PlanContext } from '../lib/suite/api/inbound';
import { pullBookingFeed, receiveRevision } from '../lib/suite/api/inbound.server';
import type { FeedClient, InboundOutcome, InboundStore } from '../lib/suite/api/inbound.server';
import { ymdToOffset } from '../lib/suite/clock';
import type { Guest } from '../lib/suite/data';


const binding: InboundBinding = { hotelId: '11111111-1111-4111-8111-111111111111', organizationId: '22222222-2222-4222-8222-222222222222', propertyId: 'prop-1', provider: 'booking', environment: 'test', roomTypes: { 'DBL-STD': 'Doble Estándar', 'DBL-SUP': 'Doble Superior' } };
const rooms = [{ number: '101', type: 'Doble Estándar', rate: 120, oos: false, capacity: 2 }, { number: '201', type: 'Doble Estándar', rate: 120, oos: false, capacity: 2 }, { number: '102', type: 'Doble Superior', rate: 150, oos: false, capacity: 2 }];
const NOW = new Date('2026-11-28T10:00:00Z');
const today = ymdToOffset('2026-11-28');
function rev(id: number, type: string, over: Record<string, unknown> = {}, item: Record<string, unknown> = {}) {
  return { id, booking_code: 'SBX-AAA111', property_id: 'prop-1', revision_type: type, created_at: '2026-11-28T09:00:00Z',
    payload: { status: type === 'cancelled' ? 'CANCELLED' : 'CREATED', checkin_date: '2026-12-01', checkout_date: '2026-12-03', total_amount: 240, currency: 'EUR', bs_ota_code: 'BDC', client: { name: 'Ana Test', email: 'a@t.invalid' }, booking_items: [{ room_id: 1, ext_room_id: 'DBL-STD', num_adults: 2, ...item }], ...over } };
}
const ctx = (reservations: ExternalReservation[] = []): PlanContext => ({ reservations, rooms, guest: null, today, nowIso: NOW.toISOString(), time: '11:00' });

function memoryStore() {
  const reservations = new Map<string, { data: ExternalReservation; version: number }>();
  const guests = new Map<string, Guest>();
  const log: InboundOutcome[] = [];
  let cursor = 0;
  const store: InboundStore = {
    async hotel(id) { return id === binding.hotelId ? { id, organizationId: binding.organizationId, timezone: 'Europe/Madrid' } : null; },
    async load(_h, rid, gid) { return { reservations: [...reservations.values()].map(r => r.data), rooms, guest: guests.get(gid) ?? null, version: reservations.get(rid)?.version ?? null }; },
    async apply(_b, g, r, expected) {
      const cur = reservations.get(r.id);
      if ((cur?.version ?? null) !== expected) return 'conflict';
      guests.set(g.id, g);
      reservations.set(r.id, { data: structuredClone(r), version: (cur?.version ?? 0) + 1 });
      return 'applied';
    },
    async cursor() { return cursor; },
    async advanceCursor(_b, revisionId) { cursor = Math.max(cursor, revisionId); return cursor; },
    async read(_h, id) { return reservations.get(id)?.data ?? null; },
    async log(_h, _b, o) { log.push(o); },
  };
  return { store, reservations, guests, log, cursor: () => cursor };
}

describe('planRevision — validación y mapeo', () => {
  it('crea la reserva en una habitación libre del tipo mapeado, con fechas reales y sin PII en el registro', () => {
    const plan = planRevision(rev(10, 'created'), binding, ctx());
    expect(plan.kind).toBe('apply');
    if (plan.kind !== 'apply') return;
    expect(plan.reservation).toMatchObject({ id: 'C-booking-SBX-AAA111', room: '101', checkInDate: '2026-12-01', checkOutDate: '2026-12-03', inDay: ymdToOffset('2026-12-01'), outDay: ymdToOffset('2026-12-03'), pax: 2, amount: 240, status: 'confirmed', stay: 'none' });
    expect(plan.reservation.external?.revisionId).toBe(10);
    expect(plan.guest.name).toBe('Ana Test');
  });
  it('rechaza otra propiedad, tipo sin correspondencia, moneda distinta y varias habitaciones', () => {
    expect(planRevision({ ...rev(1, 'created'), property_id: 'otra' }, binding, ctx())).toMatchObject({ kind: 'rejected', reason: 'property_mismatch' });
    expect(planRevision(rev(1, 'created', {}, { ext_room_id: 'SUITE' }), binding, ctx())).toMatchObject({ kind: 'rejected', reason: 'room_type_unmapped' });
    expect(planRevision(rev(1, 'created', { currency: 'BGN' }), binding, ctx())).toMatchObject({ kind: 'rejected', reason: 'currency_unsupported' });
    const two = rev(1, 'created'); (two.payload as { booking_items: unknown[] }).booking_items.push({ ext_room_id: 'DBL-STD', num_adults: 1 });
    expect(planRevision(two, binding, ctx())).toMatchObject({ kind: 'rejected', reason: 'multi_room_unsupported' });
    expect(planRevision(rev(1, 'created', {}, { num_adults: 3 }), binding, ctx())).toMatchObject({ kind: 'rejected', reason: 'capacity_exceeded' });
  });
  it('no bloquea habitaciones por solicitudes pendientes y evita sobreventa', () => {
    expect(planRevision(rev(1, 'requested', { status: 'REQUESTED' }), binding, ctx())).toMatchObject({ kind: 'ignored', reason: 'request_pending' });
    const busy = (id: string, room: string) => ({ id, guestId: 'g', room, inDay: ymdToOffset('2026-12-02'), outDay: ymdToOffset('2026-12-04'), eta: '', pax: 1, channel: 'Recepción', amount: 1, status: 'confirmed', stay: 'none', notes: '', createdDay: 0 }) as ExternalReservation;
    expect(planRevision(rev(1, 'created'), binding, ctx([busy('A', '101'), busy('B', '201')]))).toMatchObject({ kind: 'rejected', reason: 'no_room_available' });
  });
});

describe('receiveRevision — guardado, duplicados, modificación y cancelación', () => {
  it('una reserva recorre creación → duplicado → modificación → cancelación como una sola fila', async () => {
    const m = memoryStore();
    expect(await receiveRevision(m.store, binding, rev(10, 'created'), NOW)).toMatchObject({ status: 'applied', action: 'created', room: '101' });
    expect(await receiveRevision(m.store, binding, rev(10, 'created'), NOW)).toMatchObject({ status: 'duplicate' });
    const mod = await receiveRevision(m.store, binding, rev(11, 'modified', { checkout_date: '2026-12-05', total_amount: 480 }), NOW);
    expect(mod).toMatchObject({ status: 'applied', action: 'modified', room: '101' });
    expect(m.reservations.get('C-booking-SBX-AAA111')?.data).toMatchObject({ checkOutDate: '2026-12-05', amount: 480, status: 'confirmed' });
    expect(await receiveRevision(m.store, binding, rev(10, 'created'), NOW)).toMatchObject({ status: 'duplicate' }); // older revision never overwrites newer
    expect(await receiveRevision(m.store, binding, rev(12, 'cancelled'), NOW)).toMatchObject({ status: 'applied', action: 'cancelled' });
    expect(m.reservations.size).toBe(1);
    const final = m.reservations.get('C-booking-SBX-AAA111')!;
    expect(final.data).toMatchObject({ status: 'cancelled', checkOutDate: '2026-12-05', amount: 480 });
    expect(final.data.history).toHaveLength(3);
    expect(m.log.map(l => l.status)).toEqual(['applied', 'duplicate', 'applied', 'duplicate', 'applied']);
    expect(JSON.stringify(m.log)).not.toContain('Ana Test');
  });
  it('una estancia en curso no se modifica desde fuera', async () => {
    const m = memoryStore();
    await receiveRevision(m.store, binding, rev(10, 'created'), NOW);
    m.reservations.get('C-booking-SBX-AAA111')!.data.stay = 'inhouse';
    expect(await receiveRevision(m.store, binding, rev(11, 'cancelled'), NOW)).toMatchObject({ status: 'rejected', reason: 'stay_in_progress' });
  });
});

describe('identidad por canal', () => {
  it('el mismo código en dos canales son dos reservas distintas y el canal queda en la reserva', async () => {
    const m = memoryStore();
    await receiveRevision(m.store, binding, rev(10, 'created'), NOW);
    await receiveRevision(m.store, { ...binding, provider: 'expedia' }, rev(10, 'created'), NOW);
    expect([...m.reservations.keys()].sort()).toEqual(['C-booking-SBX-AAA111', 'C-expedia-SBX-AAA111']);
    expect(m.reservations.get('C-booking-SBX-AAA111')?.data.channel).toBe('Booking.com');
    expect(m.reservations.get('C-expedia-SBX-AAA111')?.data).toMatchObject({ channel: 'Expedia', room: '201' });
  });
});

describe('pullBookingFeed — lectura del canal con posición durable', () => {
  const dates = (n: number) => ({ checkin_date: `2027-01-${String(n).padStart(2, '0')}`, checkout_date: `2027-01-${String(n + 1).padStart(2, '0')}` });
  const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ ...rev(from + i, 'created', dates(1 + i)), booking_code: `SBX-${from + i}` }));
  function channel(revisions: ReturnType<typeof rev>[]) {
    const asked: number[] = [], acked: number[] = []; let failAckOn: number | null = null;
    const client: FeedClient = {
      async feed(_t, _p, input) { const { since, limit } = input as { since: number; limit: number }; asked.push(since); const list = revisions.filter(r => r.id > since).slice(0, limit); return { booking_revisions: list as never, next_cursor: list.at(-1)?.id ?? since }; },
      async acknowledge(_t, id) { if (id === failAckOn) { failAckOn = null; throw new Error('network down'); } acked.push(id); },
    };
    return { client, asked, acked, failOn: (id: number) => { failAckOn = id; } };
  }
  it('guarda, confirma y avanza en orden; una segunda lectura no repite nada', async () => {
    const m = memoryStore(), c = channel(many(1, 3));
    expect(await pullBookingFeed(m.store, binding, c.client, 't', { now: () => NOW })).toMatchObject({ processed: 3, acknowledged: 3, cursor: 3, blocked: null, more: false });
    expect(c.acked).toEqual([1, 2, 3]);
    expect(await pullBookingFeed(m.store, binding, c.client, 't', { now: () => NOW })).toMatchObject({ processed: 0, acknowledged: 0, cursor: 3 });
    expect(c.asked).toEqual([0, 3]);
    expect(m.reservations.size).toBe(3);
  });
  it('una revisión rechazada no se confirma ni se salta, y vuelve en la lectura siguiente', async () => {
    const m = memoryStore();
    const c = channel([many(1, 1)[0]!, { ...rev(2, 'created', { currency: 'USD' }), booking_code: 'SBX-2' }, many(3, 3)[0]!]);
    const first = await pullBookingFeed(m.store, binding, c.client, 't', { now: () => NOW });
    expect(first).toMatchObject({ acknowledged: 1, cursor: 1, blocked: { revisionId: 2, reason: 'currency_unsupported' } });
    expect(c.acked).toEqual([1]);
    expect(m.cursor()).toBe(1);
    expect((await pullBookingFeed(m.store, binding, c.client, 't', { now: () => NOW })).blocked).toEqual({ revisionId: 2, reason: 'currency_unsupported' });
    expect(m.reservations.size).toBe(1);
  });
  it('si la confirmación falla tras guardar, al reintentar no duplica la reserva', async () => {
    const m = memoryStore(), c = channel(many(1, 2));
    c.failOn(2);
    await expect(pullBookingFeed(m.store, binding, c.client, 't', { now: () => NOW })).rejects.toThrow('network down');
    expect(m.cursor()).toBe(1);
    expect(m.reservations.size).toBe(2);
    expect(await pullBookingFeed(m.store, binding, c.client, 't', { now: () => NOW })).toMatchObject({ processed: 1, acknowledged: 1, cursor: 2 });
    expect(m.reservations.size).toBe(2);
    expect(m.log.at(-1)).toMatchObject({ status: 'duplicate' });
  });
  it('respeta el tope de páginas, avisa de que queda trabajo y continúa después', async () => {
    const m = memoryStore(), c = channel(many(1, 5));
    expect(await pullBookingFeed(m.store, binding, c.client, 't', { limit: 2, maxPages: 2, now: () => NOW })).toMatchObject({ processed: 4, cursor: 4, more: true });
    expect(await pullBookingFeed(m.store, binding, c.client, 't', { limit: 2, maxPages: 2, now: () => NOW })).toMatchObject({ processed: 1, cursor: 5, more: false });
    expect(c.acked).toEqual([1, 2, 3, 4, 5]);
  });
});
