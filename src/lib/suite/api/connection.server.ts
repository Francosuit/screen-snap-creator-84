import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { resolveTimeZone } from '../clock';
import { CHANNELS, CHANNEL_NAMES, channelState } from './distribution';
import type { ChannelEvidence, ChannelId } from './distribution';
import type { ChannelManagerStatus } from './connection-contracts';

export interface AuthorizedHotel { id: string; name: string; organizationId: string; timezone: string }
export interface HotelAccessReader {
  canManage(hotelId: string, userId: string): Promise<boolean>;
  hotel(hotelId: string): Promise<AuthorizedHotel | null>;
}
/** Both module ceiling and active owner/director role must pass in the database. */
export function hotelAccessReader(client: SupabaseClient<Database>): HotelAccessReader {
  return {
    async canManage(hotelId, userId) {
      const [module, role] = await Promise.all([
        client.rpc('suite_can_access', { _hotel: hotelId, _module: 'integraciones' }),
        client.rpc('has_hotel_role', { _hotel: hotelId, _uid: userId, _roles: ['owner', 'director'] }),
      ]);
      if (module.error || role.error) throw new Error('No se pudieron comprobar los permisos. Reintenta.');
      return module.data === true && role.data === true;
    },
    async hotel(hotelId) {
      const { data, error } = await client.from('hotels').select('id,name,org_owner,timezone').eq('id', hotelId).eq('archived', false).maybeSingle();
      if (error) throw new Error('No se pudo consultar el hotel. Reintenta.');
      return data ? { id: data.id, name: data.name, organizationId: data.org_owner, timezone: resolveTimeZone(data.timezone) } : null;
    },
  };
}
export async function authorizeConnectionHotel(reader: HotelAccessReader, hotelId: string, verifiedUserId: string): Promise<AuthorizedHotel> {
  if (!verifiedUserId || !await reader.canManage(hotelId, verifiedUserId)) throw new Error('No tienes permiso para administrar las integraciones de este hotel.');
  const hotel = await reader.hotel(hotelId);
  if (!hotel || hotel.id !== hotelId) throw new Error('No tienes permiso para administrar las integraciones de este hotel.');
  return hotel;
}

/** Channel Manager status for one authorized hotel. No direct channel has an adapter with official
 * access yet, so there is no evidence to read and every channel reports `not_connected`. When a
 * channel is wired, its evidence comes from backend records here, never from the browser. */
export function channelManagerStatus(hotel: AuthorizedHotel, evidence: Partial<Record<ChannelId, ChannelEvidence>> = {}): ChannelManagerStatus {
  return {
    hotelId: hotel.id, hotelName: hotel.name, hotelTimezone: hotel.timezone,
    channels: CHANNELS.map(channel => {
      const e = evidence[channel] ?? {};
      return { channel, name: CHANNEL_NAMES[channel], state: channelState(e), capabilities: [], roomsMapped: 0, ratesMapped: 0, lastSyncAt: e.verifiedAt ?? null, lastError: e.lastError ?? null };
    }),
  };
}
