import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { handleSuiteApiRead, handleSuiteCatalogRead } from '../lib/suite/api/suite-api.server';
import { newSuiteCredentials, signSuiteBody, canonicalSuiteRequest } from '../lib/suite/api/suite-api-crypto.server';
import { ymdToOffset } from '../lib/suite/clock';
import { tariffPlanSchema } from '../lib/suite/tariffs';

const HOTEL = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const INTEGRATION = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-29T08:00:00Z');
const ROOT = 'synthetic-test-root-for-api-read-regressions';
type Row = Record<string, unknown>;
const reservation = (n: number, overrides: Row = {}): Row => {
  const id = `R-${String(n).padStart(5, '0')}`;
  return { id, hotel_id: HOTEL, version: 1, data: {
    id, guestId: 'private-guest', room: '101', inDay: ymdToOffset('2027-01-01'), outDay: ymdToOffset('2027-01-03'),
    pax: 2, amount: 200, status: 'confirmed', stay: 'none', channel: 'Recepción', notes: 'PRIVATE NOTE', createdDay: 49,
    ...overrides,
  } };
};

/** Synthetic Data API transport, real handler/signature/projection. Never connects to Cloud. */
async function fixture(rows: Row[], options: { cap?: number; archived?: boolean; permissions?: string[] } = {}) {
  const credentials = await newSuiteCredentials(ROOT);
  const tables: Record<string, Row[]> = {
    suite_api_integrations: [{ id: INTEGRATION, hotel_id: HOTEL, organization_id: ORG, status: 'active',
      key_prefix: credentials.keyPrefix, key_hash: credentials.keyHash, signing_secret_ciphertext: credentials.encryptedSecret,
      permissions: options.permissions ?? ['reservations:read', 'availability:read'], request_limit_per_minute: 60 }],
    hotels: [{ id: HOTEL, org_owner: ORG, archived: options.archived ?? false, timezone: 'Europe/Madrid' }],
    hotel_reservations: rows,
    hotel_rooms: [{ hotel_id: HOTEL, number: '101', type: 'Doble', rate: 100, capacity: 2, archived: false }],
    hotel_room_operations: [], hotel_guests: [], suite_api_events: [],
  };
  const requests: string[] = [];
  const from = (table: string) => {
    let selected = [...(tables[table] ?? [])];
    let limit = options.cap ?? 137;
    let range: [number, number] | undefined;
    let single = false;
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { selected = selected.filter(r => r[key] === value); return query; },
      gt: (key: string, value: string) => { selected = selected.filter(r => String(r[key]) > value); return query; },
      order: (key: string) => { selected.sort((a, b) => String(a[key]) < String(b[key]) ? -1 : String(a[key]) > String(b[key]) ? 1 : 0); return query; },
      limit: (n: number) => { limit = Math.min(n, options.cap ?? 137); return query; },
      range: (a: number, b: number) => { range = [a, b]; return query; },
      maybeSingle: () => { single = true; return query; },
      update: () => query,
      insert: (row: Row) => { tables[table]?.push(row); return query; },
      then: (resolve: (value: unknown) => unknown) => {
        requests.push(table);
        const page = (range ? selected.slice(range[0], range[1] + 1) : selected).slice(0, limit);
        return Promise.resolve({ data: single ? page[0] ?? null : page, error: null }).then(resolve);
      },
    };
    return query;
  };
  const admin = { from, rpc: async () => ({ data: true, error: null }) } as unknown as SupabaseClient;
  const timestamp = String(NOW.getTime() / 1000);
  const headers = new Headers({ Authorization: `Bearer ${credentials.apiKey}`, 'X-Suite-Timestamp': timestamp,
    'X-Suite-Signature-256': await signSuiteBody('', credentials.signingSecret, timestamp) });
  const read = (kind: 'reservations' | 'availability', page: unknown = {}) =>
    handleSuiteApiRead(admin, INTEGRATION, kind, headers, ROOT, kind === 'availability' ? '2027-01-01' : undefined, NOW, page);
  const catalogRequest = async (resource: string, query: Record<string, string> = {}) => {
    const url = `https://suite.example.invalid/api/public/suite/${INTEGRATION}/catalog/${resource}?${new URLSearchParams(query)}`;
    const h = new Headers(headers); h.set('X-Suite-API-Version', '2');
    h.set('X-Suite-Signature-256', await signSuiteBody(canonicalSuiteRequest('GET', url), credentials.signingSecret, timestamp));
    return new Request(url, { headers: h });
  };
  const catalog = async (resource: string, query: Record<string, string> = {}) => handleSuiteCatalogRead(admin, INTEGRATION, resource, await catalogRequest(resource, query), ROOT, NOW);
  const catalogRaw = (resource: string, request: Request) => handleSuiteCatalogRead(admin, INTEGRATION, resource, request, ROOT, NOW);
  return { read, tables, requests, headers, catalog, catalogRequest, catalogRaw };
}

describe('Suite API v2 catalog extends the same hotel-scoped credentials', () => {
  it('P07 quotes a configured plan using the existing signed catalog and PMS availability', async () => {
    const f = await fixture([]);
    const plan = tariffPlanSchema.parse({id:'standard',name:'Standard',active:true,currency:'EUR',priceCents:12550,minNights:null,maxNights:null,closed:false,cancellationTerms:null,rules:[{id:'winter',scope:'hotel',target:'',from:'2027-01-01',to:'2027-01-03',priority:3,priceCents:15000,minNights:null,maxNights:null,closed:false}]});
    f.tables['hotel_tariff_plans'] = [{hotel_id:HOTEL,id:plan.id,data:plan,version:2}];
    const query = {plan:'standard',room:'101',from:'2027-01-01',to:'2027-01-04',pax:'2'};
    const response = await f.catalog('rates',query);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.planVersion).toBe(2); expect(result.advisory).toBe(true);
    expect(result.quote.ok).toBe(true); expect(result.quote.totalCents).toBe(42550);
    f.tables['hotel_room_operations'] = [{hotel_id:HOTEL,id:'101',data:{oos:true}}];
    expect((await (await f.catalog('rates',query)).json()).quote).toEqual({ok:false,reason:'unavailable'});
    const signed = await f.catalogRequest('rates',query);
    const replay = new Request(signed.url.replace('pax=2','pax=1'),{headers:signed.headers});
    expect((await f.catalogRaw('rates',replay)).status).toBe(401);
  });
  it('P07 honors plan validity and closures without modifying reservations through the API', async () => {
    const f = await fixture([reservation(1,{status:'cancelled',amount:123.45})]);
    const plan = tariffPlanSchema.parse({id:'standard',name:'Standard',active:true,currency:'EUR',priceCents:10000,minNights:null,maxNights:null,closed:true,validFrom:'2027-01-01',validTo:'2027-02-01',cancellationTerms:null,rules:[]});
    f.tables['hotel_tariff_plans'] = [{hotel_id:HOTEL,id:plan.id,data:plan,version:3}];
    const before = structuredClone(f.tables['hotel_reservations']);
    const query = {plan:'standard',room:'101',from:'2027-01-01',to:'2027-01-04'};
    expect((await (await f.catalog('rates',query)).json()).quote).toEqual({ok:false,reason:'sales_closed'});
    expect((await (await f.catalog('rates',{...query,to:'2027-02-02'})).json()).quote).toEqual({ok:false,reason:'outside_validity'});
    expect(f.tables['hotel_reservations']).toEqual(before);
  });
  it('returns hotel details without organization identity or unrelated fields', async () => {
    const f = await fixture([]); Object.assign(f.tables['hotels']![0]!, { name: 'Stored hotel', address: 'Stored address', privateKey: 'NEVER_EXPORT' });
    const response = await f.catalog('hotel'); expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store'); const result = await response.json();
    expect(result.apiVersion).toBe('2'); expect(result.hotel.name).toBe('Stored hotel');
    expect(JSON.stringify(result)).not.toContain(ORG); expect(JSON.stringify(result)).not.toContain('NEVER_EXPORT');
  });
  it('paginates all rooms with a lower Data API cap and never exports internal room notes', async () => {
    const f = await fixture([], { cap: 17 });
    f.tables['hotel_rooms'] = Array.from({ length: 121 }, (_, i) => ({ hotel_id: HOTEL, number: String(i + 1).padStart(4, '0'), type: 'Doble', rate: 100.5, archived: false, notes: 'PRIVATE' }));
    f.tables['hotel_rooms'].push({ hotel_id: 'other', number: 'OTHER', archived: false });
    const first = await (await f.catalog('rooms')).json(); expect(first.rooms).toHaveLength(100); expect(first.pagination.hasMore).toBe(true);
    const next = await (await f.catalog('rooms', { cursor: first.pagination.nextCursor })).json(); expect(next.rooms).toHaveLength(21);
    expect(new Set([...first.rooms, ...next.rooms].map(r => r.number)).size).toBe(121);
    expect(JSON.stringify(first)).not.toContain('PRIVATE'); expect(JSON.stringify(next)).not.toContain('OTHER');
  });
  it('reports stored fractional base rates and unknown restrictions, not invented date pricing', async () => {
    const f = await fixture([]); f.tables['hotel_rooms']![0]!['rate'] = 100.50;
    const result = await (await f.catalog('rates', { type: 'Doble', room: '101' })).json();
    expect(result.rates).toEqual([{ room: '101', category: 'Doble', amount: 100.50, currency: 'EUR', basis: 'stored_room_base', date: null }]);
    expect(result.restrictions).toBeNull(); expect(result.restrictionsStatus).toBe('not_configured');
  });
  it('inventory reuses full PMS occupancy, including room-transfer history', async () => {
    const f = await fixture([reservation(1, { room: '102', transfers: [{ id: 'M', fromRoom: '101', toRoom: '102', day: ymdToOffset('2027-01-02'), at: '2027-01-02T09:00:00Z', reason: 'Private', userId: 'Private', actor: 'Private' }] })]);
    const result = await (await f.catalog('inventory', { date: '2027-01-01' })).json();
    expect(result.inventory).toEqual([{ date: '2027-01-01', room: '101', rate: 100, available: false }]);
  });
  it('cannot replay a valid signature on another query or path', async () => {
    const f = await fixture([]); const request = await f.catalogRequest('rooms', { limit: '10' });
    expect((await f.catalogRaw('rooms', new Request(request.url.replace('limit=10', 'limit=20'), { headers: request.headers }))).status).toBe(401);
    expect((await f.catalogRaw('rates', new Request(request.url.replace('/rooms', '/rates'), { headers: request.headers }))).status).toBe(401);
    expect(f.requests).not.toContain('hotel_rooms');
  });
  it('requires version, permissions and an active hotel before data access', async () => {
    const f = await fixture([], { permissions: ['reservations:read'] });
    const request = await f.catalogRequest('rooms'); request.headers.delete('X-Suite-API-Version');
    expect((await f.catalogRaw('rooms', request)).status).toBe(400);
    expect((await f.catalog('rooms')).status).toBe(403); expect(f.requests).not.toContain('hotel_rooms');
    const archived = await fixture([], { archived: true }); expect((await archived.catalog('rooms')).status).toBe(403);
    expect(archived.requests).not.toContain('hotel_rooms');
  });
  it('rejects invalid filters, unknown resources and missing inventory dates', async () => {
    const f = await fixture([]);
    expect((await f.catalog('rooms', { limit: '101' })).status).toBe(400);
    expect((await f.catalog('rooms', { unexpected: 'value' })).status).toBe(400);
    expect((await f.catalog('inventory')).status).toBe(400); expect((await f.catalog('unknown')).status).toBe(404);
    expect(f.requests).not.toContain('hotel_rooms');
  });
});

describe('Suite API paged reads and complete availability', () => {
  it('exports original and current room intervals without private transfer details', async () => {
    const f = await fixture([reservation(1, { room: '102', transfers: [{ id: 'move-1', fromRoom: '101', toRoom: '102', day: ymdToOffset('2027-01-02'), at: '2027-01-02T09:00:00Z', userId: 'private-operator', actor: 'PRIVATE OPERATOR', reason: 'PRIVATE REASON' }] })]);
    const result = await (await f.read('reservations')).json();
    expect(result.reservations[0].roomStays).toEqual([{ room: '101', checkInDate: '2027-01-01', checkOutDate: '2027-01-02' }, { room: '102', checkInDate: '2027-01-02', checkOutDate: '2027-01-03' }]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE REASON'); expect(JSON.stringify(result)).not.toContain('private-operator');
    expect((await (await f.read('availability')).json()).availability[0].available).toBe(false);
  });

  it('exposes every row beyond 500, without duplicates, despite a lower response cap', async () => {
    const f = await fixture(Array.from({ length: 601 }, (_, i) => reservation(i + 1)));
    const first = await f.read('reservations');
    expect(first.status).toBe(200);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    const a = await first.json();
    expect(a.reservations).toHaveLength(500);
    expect(a.pagination).toEqual({ limit: 500, hasMore: true, nextCursor: 'R-00500' });
    const b = await (await f.read('reservations', { cursor: a.pagination.nextCursor })).json();
    expect(b.reservations).toHaveLength(101);
    expect(b.pagination).toEqual({ limit: 500, hasMore: false, nextCursor: null });
    expect(new Set([...a.reservations, ...b.reservations].map(r => r.localId)).size).toBe(601);
    expect(f.requests).not.toContain('hotel_guests');
    expect(f.requests).not.toContain('hotel_rooms');
  });

  it('never exports guest identity, private notes or rows belonging to another hotel', async () => {
    const f = await fixture([reservation(1), { ...reservation(2), hotel_id: 'other-hotel' }]);
    const result = await (await f.read('reservations', { limit: '10' })).json();
    expect(result.reservations).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('PRIVATE NOTE');
    expect(JSON.stringify(result)).not.toContain('private-guest');
    expect(result.reservations[0].localId).toBe('R-00001');
  });

  it('availability still considers a blocking reservation beyond the first 500 rows', async () => {
    const rows = Array.from({ length: 600 }, (_, i) => reservation(i + 1, { status: 'cancelled' }));
    rows.push(reservation(601));
    const f = await fixture(rows);
    const response = await f.read('availability', { limit: 1 });
    expect(response.status).toBe(200);
    expect((await response.json()).availability).toEqual([{ date: '2027-01-01', room: '101', rate: 100, available: false }]);
  });

  it.each(['reservations', 'availability'] as const)('refuses %s for an archived hotel before reading operations', async kind => {
    const f = await fixture([reservation(1)], { archived: true });
    const response = await f.read(kind);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'hotel_unavailable' });
    expect(f.requests).not.toContain('hotel_reservations');
  });

  it('retains permission and signature verification before data access', async () => {
    const f = await fixture([reservation(1)], { permissions: ['availability:read'] });
    expect((await f.read('reservations')).status).toBe(403);
    f.headers.set('X-Suite-Signature-256', `sha256=${'0'.repeat(64)}`);
    expect((await f.read('availability')).status).toBe(401);
    expect(f.requests).not.toContain('hotel_reservations');
  });

  it('rejects invalid pagination rather than returning a misleading empty result', async () => {
    const f = await fixture([reservation(1)]);
    for (const page of [{ limit: 0 }, { limit: 501 }, { limit: 'bad' }, { cursor: '' }]) {
      const response = await f.read('reservations', page);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_pagination' });
    }
    expect(f.requests).not.toContain('hotel_reservations');
  });

  it('advances past excluded historical zero-night rows and does not hide later rows', async () => {
    const f = await fixture([reservation(1, { inDay: 50, outDay: 50, stay: 'finished' }), reservation(2)]);
    const a = await (await f.read('reservations', { limit: 1 })).json();
    expect(a.reservations).toEqual([]);
    expect(a.excludedZeroNight).toEqual(['R-00001']);
    expect(a.pagination.nextCursor).toBe('R-00001');
    const b = await (await f.read('reservations', { cursor: a.pagination.nextCursor, limit: 1 })).json();
    expect(b.reservations[0].localId).toBe('R-00002');
    expect(b.pagination.hasMore).toBe(false);
  });

  it('reports conflicting calendar rows on the requested page instead of exporting them', async () => {
    const f = await fixture([reservation(1, { checkInDate: '2027-02-01', checkOutDate: '2027-02-03' })]);
    const response = await f.read('reservations');
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'invalid_pms_calendar', reservationIds: ['R-00001'] });
  });
});