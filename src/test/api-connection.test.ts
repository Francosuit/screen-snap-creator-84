import { describe, expect, it, vi } from 'vitest';
import { connectionHotelInput } from '../lib/suite/api/connection-contracts';
import { authorizeConnectionHotel, channelManagerStatus } from '../lib/suite/api/connection.server';
import { CHANNELS, channelState } from '../lib/suite/api/distribution';

// Synthetic fixtures, no provider access or hotel writes.
const hotel = { id: '00000000-0000-4000-8000-000000000001', name: 'Isolated test', organizationId: '00000000-0000-4000-8000-000000000002', timezone: 'Europe/Madrid' };
describe('Channel Manager: hotel authorization and honest channel state', () => {
  it('denies unauthorized hotel before reading its organization or configuration', async () => {
    const reader = { canManage: vi.fn(async () => false), hotel: vi.fn(async () => hotel) };
    await expect(authorizeConnectionHotel(reader, hotel.id, 'user')).rejects.toThrow();
    expect(reader.hotel).not.toHaveBeenCalled();
  });
  it('accepts only the hotel fetched under a verified authorized identity', async () => {
    const reader = { canManage: vi.fn(async () => true), hotel: vi.fn(async () => hotel) };
    expect(await authorizeConnectionHotel(reader, hotel.id, 'user')).toEqual(hotel);
    await expect(authorizeConnectionHotel(reader, '00000000-0000-4000-8000-000000000003', 'user')).rejects.toThrow();
    await expect(authorizeConnectionHotel(reader, hotel.id, '')).rejects.toThrow();
  });
  it('rejects client-selected property, organization and credential references', () => {
    expect(connectionHotelInput.safeParse({ hotelId: hotel.id }).success).toBe(true);
    for (const field of ['propertyId', 'organizationId', 'credentialRef']) expect(connectionHotelInput.safeParse({ hotelId: hotel.id, [field]: 'injected' }).success).toBe(false);
  });
  it('reports every direct channel as not connected when the backend holds no evidence', () => {
    const status = channelManagerStatus(hotel);
    expect(status.channels.map(c => c.channel)).toEqual([...CHANNELS]);
    for (const c of status.channels) expect(c).toMatchObject({ state: 'not_connected', capabilities: [], roomsMapped: 0, ratesMapped: 0, lastSyncAt: null, lastError: null });
    expect(JSON.stringify(status)).not.toMatch(/quendoo|channex|siteminder/i);
  });
  it('never shows connected without a real verified exchange', () => {
    expect(channelState({})).toBe('not_connected');
    expect(channelState({ accessRequestedAt: '2026-12-10T00:00:00Z' })).toBe('pending_authorization');
    expect(channelState({ credentialsReady: true })).toBe('incomplete');
    expect(channelState({ credentialsReady: true, roomsMapped: true, ratesMapped: true })).toBe('incomplete');
    expect(channelState({ credentialsReady: true, roomsMapped: true, ratesMapped: true, verifiedAt: '2026-12-10T00:00:00Z' })).toBe('connected');
    expect(channelState({ credentialsReady: true, roomsMapped: true, verifiedAt: '2026-12-10T00:00:00Z' })).toBe('incomplete');
  });
  it('an error always shows, and one channel never affects another', () => {
    const verified = { credentialsReady: true, roomsMapped: true, ratesMapped: true, verifiedAt: '2026-12-10T00:00:00Z' };
    expect(channelState({ ...verified, lastError: 'timeout' })).toBe('error');
    expect(channelState({ credentialsReady: true, lastError: 'auth' })).toBe('error');
    expect(channelState({ ...verified, syncing: true })).toBe('syncing');
    const status = channelManagerStatus(hotel, { booking: { ...verified, lastError: 'timeout' } });
    expect(status.channels.map(c => c.state)).toEqual(['error', 'not_connected', 'not_connected']);
  });
});
