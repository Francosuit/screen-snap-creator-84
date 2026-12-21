import { CHANNELS } from './distribution';
import type { ChannelCapability, ChannelId } from './distribution';
import type { FeedClient } from './inbound.server';

export interface ChannelEventInput { externalEventId: string; propertyId: string; kind: string; payload: Record<string, unknown> }
/**
 * One connector per channel. Every operation is optional: a connector implements only what the channel's
 * official, authorized access really offers, and the hub offers only what is implemented. Nothing here
 * may be written from guessed endpoints: a method exists once the official documentation and access do.
 */
export interface ChannelConnector {
  channel: ChannelId;
  /** Operations implemented against the official API. Empty = nothing can be exchanged yet. */
  capabilities: readonly ChannelCapability[];
  /** Names of the server secrets this connector needs. Values never leave the server. */
  secrets: readonly string[];
  // Authentication of inbound calls: verify the RAW body before anything is parsed.
  verifyWebhook?(raw: string, headers: Headers, secrets: Readonly<Record<string, string>>): Promise<boolean>;
  parseWebhook?(raw: string): ChannelEventInput[];
  /** Channel format → canonical revision (distribution.ts). */
  toRevision?(event: ChannelEventInput): unknown;
  // Initial import.
  listProperties?(secrets: Readonly<Record<string, string>>): Promise<{ id: string; name: string }[]>;
  listRooms?(secrets: Readonly<Record<string, string>>, propertyId: string): Promise<{ code: string; name: string }[]>;
  listRates?(secrets: Readonly<Record<string, string>>, propertyId: string): Promise<{ code: string; name: string; roomCode?: string }[]>;
  /** Polling of reservations (new, modified, cancelled) when the channel has no webhooks. */
  feed?: FeedClient;
  // Outbound distribution.
  pushAvailability?(secrets: Readonly<Record<string, string>>, propertyId: string, days: { date: string; roomCode: string; available: number }[]): Promise<void>;
  pushRates?(secrets: Readonly<Record<string, string>>, propertyId: string, days: { date: string; rateCode: string; amount: number }[]): Promise<void>;
}
export type ConnectorRegistry = ReadonlyMap<string, ChannelConnector>;
/** No channel has granted Suite partner access yet (see CHANNEL_ACCESS), so no connector implements any operation. */
export const channelConnectors: ConnectorRegistry = new Map(CHANNELS.map(channel => [channel, { channel, capabilities: [], secrets: [] }]));
