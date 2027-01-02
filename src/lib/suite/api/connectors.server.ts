import { CHANNELS, CHANNEL_CAPABILITIES, isChannel } from './distribution';
import type { ChannelCapability, ChannelId } from './distribution';
import type { FeedClient } from './inbound.server';
import type { DistributionDay, DistributionSnapshot } from './outbound';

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
  /** Canonical cents, currency and explicit restrictions; adapters translate official wire formats. */
  pushRestrictions?(secrets: Readonly<Record<string, string>>, propertyId: string, days: readonly DistributionDay[]): Promise<void>;
  /** Read-back is evidence only, never an inventory source or automatic repair. */
  readDistribution?(secrets: Readonly<Record<string, string>>, propertyId: string): Promise<DistributionSnapshot>;
}
export type ConnectorRegistry = ReadonlyMap<string, ChannelConnector>;
/** Validate implementation declarations, never partner access or a hotel's connection evidence. */
export function createConnectorRegistry(connectors: readonly ChannelConnector[]): ConnectorRegistry {
  const registry = new Map<string, ChannelConnector>();
  for (const connector of connectors) {
    if (!isChannel(connector.channel) || registry.has(connector.channel)) throw new Error('Invalid or duplicate channel connector');
    if (new Set(connector.capabilities).size !== connector.capabilities.length || connector.capabilities.some(c => !(CHANNEL_CAPABILITIES as readonly string[]).includes(c))) throw new Error('Invalid connector capabilities');
    if (new Set(connector.secrets).size !== connector.secrets.length || connector.secrets.some(name => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) throw new Error('Invalid connector secret names');
    if (Boolean(connector.verifyWebhook) !== Boolean(connector.parseWebhook)) throw new Error('Webhook requires verification and parsing');
    for (const capability of connector.capabilities) {
      const implemented = capability === 'availability' ? Boolean(connector.pushAvailability)
        : capability === 'rates' ? Boolean(connector.pushRates)
        : capability === 'restrictions' ? Boolean(connector.pushRestrictions)
        : capability === 'sync.status' ? Boolean(connector.readDistribution)
        : capability.startsWith('reservations.') ? Boolean(connector.toRevision && (connector.feed || (connector.verifyWebhook && connector.parseWebhook)))
        : false;
      if (!implemented) throw new Error('Connector capability has no implementation');
    }
    registry.set(connector.channel, Object.freeze({ ...connector, capabilities: Object.freeze([...connector.capabilities]), secrets: Object.freeze([...connector.secrets]) }));
  }
  return registry;
}
/** No channel has granted Suite partner access yet (see CHANNEL_ACCESS), so no connector implements any operation. */
export const channelConnectors = createConnectorRegistry(CHANNELS.map(channel => ({ channel, capabilities: [], secrets: [] })));
