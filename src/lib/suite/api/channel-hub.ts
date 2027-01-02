import { z } from 'zod';
import { CHANNELS, channelState } from './distribution';
import type { ChannelId, ChannelState } from './distribution';

/** Integration Hub contracts. Pure and client-safe: no I/O, no credentials. */
const channel = z.enum(CHANNELS);
const hotelId = z.string().uuid();
export const hubHotelInput = z.object({ hotelId }).strict();
export const hubChannelInput = z.object({ hotelId, channel }).strict();
export const hubConnectInput = z.object({ hotelId, channel, propertyId: z.string().trim().min(1).max(191), propertyName: z.string().trim().max(160).default('') }).strict();
export const hubMapInput = z.object({
  hotelId, channel, kind: z.enum(['room', 'rate']), externalCode: z.string().trim().min(1).max(191), externalName: z.string().trim().max(160).default(''),
  /** Both empty removes the mapping. */
  roomType: z.string().trim().max(120).default(''), roomNumber: z.string().trim().max(40).default(''),
}).strict();

export interface HubConnection { channel: ChannelId; environment: string; propertyId: string; propertyName: string | null; accessRequestedAt: string; credentialsReady: boolean; verifiedAt: string | null; lastSyncAt: string | null; lastError: string | null; disconnectedAt: string | null }
export interface HubMap { channel: ChannelId; kind: 'room' | 'rate'; externalCode: string; externalName: string | null; roomType: string | null; roomNumber: string | null }
export type HubEventStatus = 'pending' | 'processing' | 'done' | 'failed' | 'dead';
export interface HubEvent { id: number; channel: ChannelId; kind: string; status: HubEventStatus; attempts: number; outcome: string | null; lastError: string | null; receivedAt: string; processedAt: string | null; nextAttemptAt: string }
export interface ChannelHubOverview {
  connections: HubConnection[]; maps: HubMap[]; events: { channel: ChannelId; status: HubEventStatus; n: number }[];
  recent: HubEvent[]; received: { channel: ChannelId; n: number }[]; rooms: { number: string; type: string }[];
}

/** What stands between Suite and each channel today, from the channel's own published terms. */
export const CHANNEL_ACCESS: Record<ChannelId, { blocker: string; url: string }> = {
  booking: { blocker: 'Booking.com tiene pausada la admisión de nuevos proveedores de conectividad y no acepta conexiones directas de un hotel individual.', url: 'https://connect.booking.com/?lang=en' },
  expedia: { blocker: 'Expedia Group exige alta como socio de conectividad: solicitud, revisión PCI, contrato de licencia y certificación antes de activar ninguna propiedad.', url: 'https://developers.expediagroup.com/supply/lodging/' },
  airbnb: { blocker: 'Airbnb evalúa a sus socios de software con requisitos técnicos, de integración y rendimiento. El acceso de Suite y la admisión de nuevas solicitudes están pendientes de confirmación.', url: 'https://www.airbnb.com/software-partners' },
};

export interface ChannelSummary { state: ChannelState; connection: HubConnection | null; roomMaps: HubMap[]; rateMaps: HubMap[]; pending: number; failed: number; processed: number; received: number }
/** Screen figures come only from stored facts. A disconnected channel keeps its history and shows as not connected. */
export function summarizeChannel(o: ChannelHubOverview, id: ChannelId): ChannelSummary {
  const stored = o.connections.find(c => c.channel === id) ?? null;
  const connection = stored && !stored.disconnectedAt ? stored : null;
  const maps = connection ? o.maps.filter(m => m.channel === id) : [];
  const roomMaps = maps.filter(m => m.kind === 'room'), rateMaps = maps.filter(m => m.kind === 'rate');
  const events = (...statuses: HubEventStatus[]) => o.events.filter(e => e.channel === id && statuses.includes(e.status)).reduce((n, e) => n + e.n, 0);
  const state = channelState(connection ? { accessRequestedAt: connection.accessRequestedAt, credentialsReady: connection.credentialsReady, roomsMapped: roomMaps.length > 0, ratesMapped: rateMaps.length > 0, verifiedAt: connection.verifiedAt, lastError: connection.lastError } : {});
  return { state, connection, roomMaps, rateMaps, pending: events('pending', 'processing'), failed: events('failed', 'dead'), processed: events('done'), received: o.received.find(r => r.channel === id)?.n ?? 0 };
}

const messages: Record<string, string> = {
  channel_forbidden: 'No tienes permiso para administrar las integraciones de este hotel.',
  channel_invalid: 'Revisa los datos: falta algún campo o no es válido.',
  channel_property_taken: 'Esa propiedad ya está asociada a otro hotel.',
  channel_property_locked: 'Este hotel ya recibió reservas de otra propiedad de este canal y no puede cambiarse.',
  channel_not_connected: 'El canal no está conectado a este hotel.',
  channel_room_unknown: 'Esa habitación o tipología no existe en este hotel.',
};
export const hubErrorMessage = (raw: string | null | undefined) => Object.entries(messages).find(([code]) => (raw ?? '').includes(code))?.[1] ?? 'No se pudo guardar el cambio. Reintenta.';
