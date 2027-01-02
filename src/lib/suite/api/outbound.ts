import { z } from 'zod';
import { CHANNELS } from './distribution';

/** Bounded, pure preparation. Values must come from PMS occupancy and tariffs.ts, not an adapter. */
const code = z.string().trim().min(1).max(191);
const date = z.iso.date();
const scope = z.object({
  organizationId: z.string().uuid(), hotelId: z.string().uuid(), channel: z.enum(CHANNELS),
  propertyId: code, environment: z.enum(['test', 'staging', 'production']),
}).strict();
const dayFields = z.object({
  date, roomCode: code, rateCode: code, available: z.number().int().nonnegative(),
  amountCents: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), currency: z.string().regex(/^[A-Z]{3}$/),
  closed: z.boolean(), closedArrival: z.boolean(), closedDeparture: z.boolean(),
  minNights: z.number().int().positive().nullable(), maxNights: z.number().int().positive().nullable(),
}).strict();
export const distributionDay = dayFields.refine(d => d.minNights === null || d.maxNights === null || d.minNights <= d.maxNights, 'Invalid night limits');
export type DistributionDay = z.infer<typeof distributionDay>;
const snapshotSchema = z.object({ scope, days: z.array(distributionDay).max(500) }).strict();
export type DistributionSnapshot = z.infer<typeof snapshotSchema>;
const mappingSchema = z.object({
  scope,
  rooms: z.array(z.object({ roomType: code, roomCode: code }).strict()).max(500),
  rates: z.array(z.object({ planId: code, roomCode: code, rateCode: code }).strict()).max(500),
}).strict();
export type DistributionMapping = z.infer<typeof mappingSchema>;
const sourceSchema = z.object({
  organizationId: z.string().uuid(), hotelId: z.string().uuid(),
  days: z.array(dayFields.omit({ roomCode: true, rateCode: true }).extend({ roomType: code, planId: code })).max(500),
}).strict();
export type DistributionSource = z.infer<typeof sourceSchema>;
const key = (d: DistributionDay) => JSON.stringify([d.date, d.roomCode, d.rateCode]);
function unique(keys: string[]) {
  if (new Set(keys).size !== keys.length) throw new Error('Ambiguous distribution mapping or day');
}
function sameScope(a: DistributionSnapshot['scope'], b: DistributionSnapshot['scope']) {
  return a.organizationId === b.organizationId && a.hotelId === b.hotelId && a.channel === b.channel
    && a.environment === b.environment && a.propertyId === b.propertyId;
}

/** No fallback rates, no allocation, no network. Missing or ambiguous mappings reject the entire batch. */
export function prepareDistribution(rawMapping: DistributionMapping, rawSource: DistributionSource): DistributionSnapshot {
  const mapping = mappingSchema.parse(rawMapping), source = sourceSchema.parse(rawSource);
  if (mapping.scope.hotelId !== source.hotelId || mapping.scope.organizationId !== source.organizationId) throw new Error('Distribution hotel mismatch');
  unique(mapping.rooms.map(r => r.roomType)); unique(mapping.rooms.map(r => r.roomCode));
  unique(mapping.rates.map(r => JSON.stringify([r.planId, r.roomCode])));
  unique(mapping.rates.map(r => r.rateCode));
  if (mapping.rates.some(r => !mapping.rooms.some(room => room.roomCode === r.roomCode))) throw new Error('Unknown mapped room');
  const days = source.days.map(({ roomType, planId, ...values }) => {
    const room = mapping.rooms.find(r => r.roomType === roomType);
    const rate = mapping.rates.find(r => r.roomCode === room?.roomCode && r.planId === planId);
    if (!room || !rate) throw new Error('Distribution mapping incomplete');
    return distributionDay.parse({ ...values, roomCode: room.roomCode, rateCode: rate.rateCode });
  });
  unique(days.map(key));
  // Every rate for the same room-night must carry the same PMS inventory.
  const inventory = new Map<string, number>();
  for (const day of days) {
    const roomNight = JSON.stringify([day.date, day.roomCode]);
    const previous = inventory.get(roomNight);
    if (previous !== undefined && previous !== day.available) throw new Error('Inconsistent PMS inventory');
    inventory.set(roomNight, day.available);
  }
  return { scope: mapping.scope, days };
}

export interface DistributionDifference { date: string; roomCode: string; rateCode: string; reason: 'missing_remote' | 'unexpected_remote' | 'different'; fields: (keyof DistributionDay)[] }
/** Compare a complete bounded window, not a paginated partial response. Never repairs or marks connected. */
export function reconcileDistribution(rawExpected: DistributionSnapshot, rawRemote: DistributionSnapshot): DistributionDifference[] {
  const expected = snapshotSchema.parse(rawExpected), remote = snapshotSchema.parse(rawRemote);
  if (!sameScope(expected.scope, remote.scope)) throw new Error('Distribution scope mismatch');
  unique(expected.days.map(key)); unique(remote.days.map(key));
  const differences: DistributionDifference[] = [];
  for (const day of expected.days) {
    const actual = remote.days.find(r => key(r) === key(day));
    const fields = actual ? (Object.keys(day) as (keyof DistributionDay)[]).filter(field => day[field] !== actual[field]) : [];
    if (!actual || fields.length) differences.push({ date: day.date, roomCode: day.roomCode, rateCode: day.rateCode, reason: actual ? 'different' : 'missing_remote', fields });
  }
  for (const day of remote.days) if (!expected.days.some(d => key(d) === key(day))) differences.push({ date: day.date, roomCode: day.roomCode, rateCode: day.rateCode, reason: 'unexpected_remote', fields: [] });
  return differences;
}