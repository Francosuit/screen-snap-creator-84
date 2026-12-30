import { z } from 'zod';
import type { Reservation, Room } from './data';
import { isCalendarDate, offsetToYmd, ymdToOffset } from './clock';
import { availableRooms } from './reservations';
import { partitionInvalidCalendars } from './api/pms';

const date = z.string().refine(isCalendarDate, 'Fecha no válida');
const cents = z.number().int().nonnegative().max(100000000).nullable();
const nights = z.number().int().positive().max(366).nullable();
const conditions = {
  priceCents: cents, minNights: nights, maxNights: nights, closed: z.boolean(),
  closedArrival: z.boolean().default(false), closedDeparture: z.boolean().default(false),
};
export const tariffRuleSchema = z.object({
  id: z.string().min(1).max(80), from: date, to: date,
  scope: z.enum(['hotel', 'type', 'room']), target: z.string().max(100), priority: z.number().int().min(0).max(1000).default(0), ...conditions,
}).strict().refine(r => r.to > r.from, 'La temporada debe terminar después de comenzar')
  .refine(r => r.scope === 'hotel' ? r.target === '' : !!r.target.trim(), 'Selecciona el tipo o la habitación')
  .refine(r => r.minNights === null || r.maxNights === null || r.minNights <= r.maxNights, 'Mínimo superior al máximo');
export const tariffPlanSchema = z.object({
  id: z.string().min(1).max(80), name: z.string().trim().min(1).max(100), active: z.boolean(),
  currency: z.literal('EUR'), validFrom: date.nullable().default(null), validTo: date.nullable().default(null), ...conditions, cancellationTerms: z.string().trim().max(4000).nullable(),
  rules: z.array(tariffRuleSchema).max(50),
}).strict().refine(p => p.validFrom === null || p.validTo === null || p.validFrom < p.validTo, 'Vigencia inválida').refine(p => p.minNights === null || p.maxNights === null || p.minNights <= p.maxNights, 'Mínimo superior al máximo')
  .refine(p => new Set(p.rules.map(r => r.id)).size === p.rules.length, 'Identificador de temporada repetido')
  .refine(p => !p.rules.some((a, i) => p.rules.slice(i + 1).some(b => a.scope === b.scope && a.target === b.target && a.priority === b.priority && a.from < b.to && b.from < a.to)), 'Temporadas solapadas para el mismo destino');
export type TariffPlan = z.infer<typeof tariffPlanSchema>;
export type TariffRule = z.infer<typeof tariffRuleSchema>;
export interface StoredTariffPlan { plan: TariffPlan; version: number }
export type TariffFailure = 'invalid_dates' | 'invalid_pax' | 'plan_invalid' | 'plan_inactive' | 'capacity_unknown' | 'capacity_exceeded' | 'unavailable' | 'invalid_calendar' | 'sales_closed' | 'min_nights' | 'max_nights' | 'price_unknown' | 'arrival_closed' | 'departure_closed' | 'outside_validity';
export interface TariffNight { date: string; amountCents: number; source: string; minNights: number | null; maxNights: number | null; closed: boolean }
export type TariffQuote = { ok: true; planId: string; currency: 'EUR'; nights: TariffNight[]; totalCents: number; cancellationTerms: string | null } | { ok: false; reason: TariffFailure };
const rank = { hotel: 0, type: 1, room: 2 };

/** Canonical type is Room.type; category is the API label for that same field.
 * Prices: room > type > hotel season > plan > stored room base. Restrictions intersect.
 * Dates are hotel-local calendar dates, always [arrival, departure); no historical repricing.
 */
export function tariffNight(plan: TariffPlan, room: Room, day: string): TariffNight | null {
  const matching = plan.rules.filter(r => r.from <= day && day < r.to && (r.scope === 'hotel' || r.target === (r.scope === 'room' ? room.number : room.type)));
  const priced = matching.filter(r => r.priceCents !== null).sort((a, b) => rank[b.scope] - rank[a.scope] || b.priority - a.priority || a.id.localeCompare(b.id));
  const base = Number.isFinite(room.rate) && room.rate >= 0 ? Math.round(room.rate * 100) : null;
  const amountCents = priced[0]?.priceCents ?? plan.priceCents ?? base;
  if (amountCents === null || !Number.isSafeInteger(amountCents)) return null;
  const mins = [plan.minNights, ...matching.map(r => r.minNights)].filter((v): v is number => v !== null);
  const maxs = [plan.maxNights, ...matching.map(r => r.maxNights)].filter((v): v is number => v !== null);
  return { date: day, amountCents, source: priced[0]?.id ?? (plan.priceCents !== null ? 'plan' : 'room_base'),
    minNights: mins.length ? Math.max(...mins) : null, maxNights: maxs.length ? Math.min(...maxs) : null,
    closed: plan.closed || matching.some(r => r.closed) };
}

/** Shared read-only PMS/API quote; occupancy reuses the existing transfer-aware engine. */
export function quoteTariff(input: { plan: TariffPlan; room: Room; reservations: Reservation[]; from: string; to: string; pax: number }): TariffQuote {
  const { room, from, to, pax } = input;
  if (!isCalendarDate(from) || !isCalendarDate(to)) return { ok: false, reason: 'invalid_dates' };
  const start = ymdToOffset(from), end = ymdToOffset(to), count = end - start;
  if (count < 1 || count > 366) return { ok: false, reason: 'invalid_dates' };
  if (!Number.isInteger(pax) || pax < 1) return { ok: false, reason: 'invalid_pax' };
  const parsed = tariffPlanSchema.safeParse(input.plan);
  if (!parsed.success) return { ok: false, reason: 'plan_invalid' };
  const plan = parsed.data;
  if ((plan.validFrom && from < plan.validFrom) || (plan.validTo && to > plan.validTo)) return { ok: false, reason: 'outside_validity' };
  const applies = (r: TariffRule, day: string) => r.from <= day && day < r.to && (r.scope === 'hotel' || r.target === (r.scope === 'room' ? room.number : room.type));
  if (plan.closedArrival || plan.rules.some(r => applies(r, from) && r.closedArrival)) return { ok: false, reason: 'arrival_closed' };
  if (plan.closedDeparture || plan.rules.some(r => applies(r, to) && r.closedDeparture)) return { ok: false, reason: 'departure_closed' };
  if (!plan.active) return { ok: false, reason: 'plan_inactive' };
  if (!room.capacity || !Number.isInteger(room.capacity)) return { ok: false, reason: 'capacity_unknown' };
  if (pax > room.capacity) return { ok: false, reason: 'capacity_exceeded' };
  const calendar = partitionInvalidCalendars(input.reservations);
  if (calendar.blocking.length) return { ok: false, reason: 'invalid_calendar' };
  if (!availableRooms(calendar.valid, [room], start, end).length) return { ok: false, reason: 'unavailable' };
  const priced: TariffNight[] = [];
  for (let day = start; day < end; day++) {
    const night = tariffNight(plan, room, offsetToYmd(day));
    if (!night) return { ok: false, reason: 'price_unknown' };
    if (night.closed) return { ok: false, reason: 'sales_closed' };
    if (night.minNights !== null && count < night.minNights) return { ok: false, reason: 'min_nights' };
    if (night.maxNights !== null && count > night.maxNights) return { ok: false, reason: 'max_nights' };
    priced.push(night);
  }
  return { ok: true, planId: plan.id, currency: 'EUR', nights: priced,
    totalCents: priced.reduce((sum, n) => sum + n.amountCents, 0), cancellationTerms: plan.cancellationTerms };
}

export const TARIFF_ERRORS: Record<TariffFailure, string> = {
  arrival_closed: 'Entrada cerrada en esa fecha.', departure_closed: 'Salida cerrada en esa fecha.', outside_validity: 'Estancia fuera de la vigencia del plan.',
  invalid_dates: 'Elige una estancia de 1 a 366 noches.', invalid_pax: 'Revisa el número de huéspedes.',
  plan_invalid: 'Revisa las reglas del plan.', plan_inactive: 'Plan inactivo.', capacity_unknown: 'Configura la capacidad de esta habitación.',
  capacity_exceeded: 'Se supera la capacidad de la habitación.', unavailable: 'Habitación ocupada o fuera de servicio.',
  invalid_calendar: 'Hay fechas de reservas inconsistentes; no se puede confirmar disponibilidad.',
  sales_closed: 'Venta cerrada para alguna noche.', min_nights: 'No se alcanza el mínimo de noches.',
  max_nights: 'Se supera el máximo de noches.', price_unknown: 'No hay precio válido configurado.',
};