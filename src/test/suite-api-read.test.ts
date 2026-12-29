import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { handleSuiteApiRead } from '../lib/suite/api/suite-api.server';
import { newSuiteCredentials, signSuiteBody } from '../lib/suite/api/suite-api-crypto.server';
import { ymdToOffset } from '../lib/suite/clock';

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
  return { read, tables, requests, headers };
}

describe('Suite API paged reads and complete availability', () => {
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