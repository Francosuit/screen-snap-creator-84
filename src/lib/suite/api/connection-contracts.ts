import { z } from 'zod';
import type { ChannelCapability, ChannelId, ChannelState } from './distribution';

/** Browser submits only the internal hotel. Channel property ids and credentials are backend-owned. */
export const connectionHotelInput = z.object({ hotelId: z.string().uuid() }).strict();
export interface ChannelConnection {
  channel: ChannelId;
  name: string;
  state: ChannelState;
  /** Capabilities proven by a real exchange. Empty until the channel is connected. */
  capabilities: ChannelCapability[];
  roomsMapped: number;
  ratesMapped: number;
  lastSyncAt: string | null;
  lastError: string | null;
}
export interface ChannelManagerStatus { hotelId: string; hotelName: string; hotelTimezone: string; channels: ChannelConnection[] }
