import { z } from 'zod';

/**
 * Suite OS distribution contract. Suite is the PMS and the channel manager: every sales channel
 * is an independent direct connection that speaks to this canonical shape through its own adapter
 * (outbound operations: ProviderAdapter in engine.server.ts; inbound bookings: inbound.ts).
 * Pure and client-safe: no I/O, no credentials.
 */
export const CHANNELS = ['booking', 'expedia', 'airbnb'] as const;
export type ChannelId = typeof CHANNELS[number];
/** `suite` is the hotel's own Suite API integration; everything else is a direct sales channel. */
export type InboundProvider = ChannelId | 'suite';
export const inboundProvider = z.enum(['suite', ...CHANNELS]);
export const CHANNEL_NAMES = { booking: 'Booking.com', expedia: 'Expedia', airbnb: 'Airbnb' } as const satisfies Record<ChannelId, string>;
export const isChannel = (value: unknown): value is ChannelId => typeof value === 'string' && (CHANNELS as readonly string[]).includes(value);

export const externalCode = z.string().trim().min(1).max(191);
const sequence = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** Canonical inbound booking revision. Adapters translate each channel's official format into it. */
export const channelRevision = z.object({
  id: sequence.refine(id => id > 0), booking_code: externalCode,
  // The channel's own property id; routing to a hotel comes only from the backend binding.
  property_id: externalCode,
  revision_type: z.enum(['created', 'modified', 'cancelled', 'no_show', 'confirmed', 'requested', 'approved']),
  payload: z.record(z.string(), z.unknown()), created_at: z.string().datetime({ offset: true }),
});
export type ChannelRevision = z.infer<typeof channelRevision>;

/** What a channel may do. An adapter declares only what its official, authorized access allows. */
export const CHANNEL_CAPABILITIES = ['availability', 'rates', 'restrictions', 'reservations.read', 'reservations.new', 'reservations.modify', 'reservations.cancel', 'sync.status'] as const;
export type ChannelCapability = typeof CHANNEL_CAPABILITIES[number];

export type ChannelState = 'not_connected' | 'pending_authorization' | 'incomplete' | 'connected' | 'syncing' | 'error';
export const CHANNEL_STATE_LABELS: Record<ChannelState, string> = {
  not_connected: 'No conectado', pending_authorization: 'Pendiente de autorización', incomplete: 'Configuración incompleta',
  connected: 'Conectado', syncing: 'Sincronizando', error: 'Error',
};
/** Facts recorded by the backend about one hotel ↔ channel connection. Absent = nothing happened. */
export interface ChannelEvidence {
  /** Official partner access was requested for this channel. */
  accessRequestedAt?: string | null;
  /** The channel granted access and server-side credentials exist. */
  credentialsReady?: boolean;
  roomsMapped?: boolean;
  ratesMapped?: boolean;
  /** A real exchange with the channel succeeded. The ONLY path to `connected`. */
  verifiedAt?: string | null;
  syncing?: boolean;
  lastError?: string | null;
}
/** Never `connected` without a real verified exchange; an error or missing mapping always shows. */
export function channelState(e: ChannelEvidence = {}): ChannelState {
  if (!e.accessRequestedAt && !e.credentialsReady) return 'not_connected';
  if (!e.credentialsReady) return 'pending_authorization';
  if (!e.roomsMapped || !e.ratesMapped || !e.verifiedAt) return e.lastError ? 'error' : 'incomplete';
  if (e.lastError) return 'error';
  return e.syncing ? 'syncing' : 'connected';
}
