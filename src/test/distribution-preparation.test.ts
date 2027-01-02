import { describe, expect, it } from 'vitest';
import { prepareDistribution, reconcileDistribution, type DistributionMapping, type DistributionSource } from '../lib/suite/api/outbound';
import { createConnectorRegistry, type ChannelConnector } from '../lib/suite/api/connectors.server';

const hotelId = '11111111-1111-4111-8111-111111111111', organizationId = '22222222-2222-4222-8222-222222222222';
const mapping: DistributionMapping = { scope: { hotelId, organizationId, channel: 'booking', propertyId: 'test-only', environment: 'test' }, rooms: [{ roomType: 'Double', roomCode: 'D' }], rates: [{ planId: 'flex', roomCode: 'D', rateCode: 'F' }] };
const source: DistributionSource = { hotelId, organizationId, days: [{ date: '2027-01-03', roomType: 'Double', planId: 'flex', available: 0, amountCents: 42550, currency: 'EUR', closed: true, closedArrival: true, closedDeparture: false, minNights: 2, maxNights: null }] };
describe('Distribution preparation — isolated, no external calls', () => {
  it('maps exact codes and preserves cents, zero inventory and explicit restrictions without modifying PMS input', () => {
    const before = JSON.stringify(source), result = prepareDistribution(mapping, source);
    expect(result.days[0]).toEqual({ date: '2027-01-03', roomCode: 'D', rateCode: 'F', available: 0, amountCents: 42550, currency: 'EUR', closed: true, closedArrival: true, closedDeparture: false, minNights: 2, maxNights: null });
    expect(JSON.stringify(source)).toBe(before);
  });
  it('rejects another hotel or organization', () => {
    expect(() => prepareDistribution(mapping, { ...source, hotelId: organizationId })).toThrow('hotel mismatch');
    expect(() => prepareDistribution(mapping, { ...source, organizationId: hotelId })).toThrow('hotel mismatch');
  });
  it('rejects missing and ambiguous room and tariff correspondences', () => {
    expect(() => prepareDistribution({ ...mapping, rates: [] }, source)).toThrow('incomplete');
    expect(() => prepareDistribution({ ...mapping, rooms: [...mapping.rooms, ...mapping.rooms] }, source)).toThrow('Ambiguous');
    expect(() => prepareDistribution({ ...mapping, rates: [{ planId: 'flex', roomCode: 'unknown', rateCode: 'F' }] }, source)).toThrow('Unknown');
  });
  it('refuses duplicate days, invalid dates, incomplete restrictions and negative inventory', () => {
    expect(() => prepareDistribution(mapping, { ...source, days: [...source.days, ...source.days] })).toThrow('Ambiguous');
    const day = source.days[0]!;
    expect(() => prepareDistribution(mapping, { ...source, days: [{ ...day, date: '2027-02-30' }] })).toThrow();
    expect(() => prepareDistribution(mapping, { ...source, days: [{ ...day, available: -1 }] })).toThrow();
    expect(() => prepareDistribution(mapping, { ...source, days: [{ ...day, maxNights: 1 }] })).toThrow('Invalid night limits');
  });
  it('rejects conflicting inventory across plans for one room-night', () => {
    const m = { ...mapping, rates: [...mapping.rates, { planId: 'other', roomCode: 'D', rateCode: 'O' }] };
    expect(() => prepareDistribution(m, { ...source, days: [...source.days, { ...source.days[0]!, planId: 'other', available: 1 }] })).toThrow('Inconsistent PMS inventory');
  });
  it('reports missing, unexpected and differing remote facts without repairing them', () => {
    const expected = prepareDistribution(mapping, source), day = expected.days[0]!;
    expect(reconcileDistribution(expected, expected)).toEqual([]);
    expect(reconcileDistribution(expected, { ...expected, days: [{ ...day, amountCents: 42551, closedArrival: false }] })[0]?.fields).toEqual(['amountCents', 'closedArrival']);
    expect(reconcileDistribution(expected, { ...expected, days: [{ ...day, date: '2027-01-04' }] }).map(d => d.reason)).toEqual(['missing_remote', 'unexpected_remote']);
  });
  it('rejects read-back from another property, channel or environment', () => {
    const expected = prepareDistribution(mapping, source);
    for (const scope of [{ ...expected.scope, propertyId: 'other' }, { ...expected.scope, channel: 'airbnb' as const }, { ...expected.scope, environment: 'production' as const }]) expect(() => reconcileDistribution(expected, { ...expected, scope })).toThrow('scope mismatch');
  });
  it('allows restrictions and read-back declarations only with real implementation methods', () => {
    const connector: ChannelConnector = { channel: 'booking', secrets: [], capabilities: ['restrictions', 'sync.status'], pushRestrictions: async () => {}, readDistribution: async () => prepareDistribution(mapping, source) };
    expect(createConnectorRegistry([connector]).get('booking')?.capabilities).toEqual(['restrictions', 'sync.status']);
    expect(() => createConnectorRegistry([{ channel: 'booking', secrets: [], capabilities: ['sync.status'] }])).toThrow('no implementation');
  });
});