import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseInboundStore } from '../lib/suite/api/inbound.server';

const HOTEL = '11111111-1111-4111-8111-111111111111';
type Row = Record<string, unknown>;
/** Minimal stand-in for the data API: filters, ordering, ranges and a hard cap on rows per response. */
function fakeAdmin(tables: Record<string, Row[]>, cap: number) {
  const requests: string[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let range: [number, number] | null = null;
    let single = false;
    const run = () => {
      requests.push(table);
      const page = (range ? rows.slice(range[0], range[1] + 1) : rows).slice(0, cap);
      return { data: single ? page[0] ?? null : page, error: null };
    };
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { rows = rows.filter(r => r[column] === value); return query; },
      order: (column: string) => { rows.sort((a, b) => String(a[column]).localeCompare(String(b[column]))); return query; },
      range: (a: number, b: number) => { range = [a, b]; return query; },
      maybeSingle: () => { single = true; return query; },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return query;
  };
  return { admin: { from } as unknown as SupabaseClient, requests };
}
const reservation = (n: number, hotel = HOTEL) => {
  const id = `R-${String(n).padStart(5, '0')}`;
  return { hotel_id: hotel, id, version: n, data: { id, room: String(100 + (n % 40)), inDay: n, outDay: n + 1, status: 'confirmed', stay: 'none' } };
};

describe('lector de reservas del motor — hoteles con muchas reservas', () => {
  it('lee todas las reservas aunque cada respuesta esté limitada y encuentra la versión de una reserva lejana', async () => {
    const rows = [...Array.from({ length: 2300 }, (_, i) => reservation(i + 1)), reservation(9000, 'otro-hotel')];
    const { admin } = fakeAdmin({ hotel_reservations: rows, hotel_rooms: [], hotel_room_operations: [], hotel_guests: [] }, 1000);
    const snap = await supabaseInboundStore(admin).load(HOTEL, 'R-02250', 'g-x');
    expect(snap.reservations).toHaveLength(2300);
    expect(new Set(snap.reservations.map(r => r.id)).size).toBe(2300);
    expect(snap.reservations.some(r => r.id === 'R-09000')).toBe(false);
    expect(snap.version).toBe(2250);
  });
  it('avanza por las filas recibidas cuando el tope es menor que la página pedida', async () => {
    const { admin } = fakeAdmin({ hotel_reservations: Array.from({ length: 750 }, (_, i) => reservation(i + 1)), hotel_rooms: [], hotel_room_operations: [], hotel_guests: [] }, 300);
    const snap = await supabaseInboundStore(admin).load(HOTEL, 'R-nueva', 'g-x');
    expect(snap.reservations).toHaveLength(750);
    expect(snap.version).toBeNull();
  });
});
