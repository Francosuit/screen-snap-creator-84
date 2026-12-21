import type { SupabaseClient } from '@supabase/supabase-js';
import type { Json } from '@/integrations/supabase/types';
import { isChannel } from './distribution';
import type { ChannelId } from './distribution';
import { inboundBinding } from './inbound';
import type { InboundBinding } from './inbound';
import { receiveRevision } from './inbound.server';
import type { InboundStore } from './inbound.server';
import type { ChannelEventInput, ConnectorRegistry } from './connectors.server';

export interface QueuedEvent extends ChannelEventInput { id: number; hotelId: string; channel: ChannelId; environment: string; attempts: number }
export interface EventResult { status: 'done' | 'failed' | 'dead'; outcome: string; error: string | null; retrySeconds: number }
/** Durable queue. `claim` must never hand the same event to two workers. */
export interface ChannelQueue {
  claim(limit: number): Promise<QueuedEvent[]>;
  /** Routing and mappings from the backend only. null = the channel is no longer connected to that hotel. */
  binding(event: QueuedEvent): Promise<InboundBinding | null>;
  finish(id: number, result: EventResult): Promise<void>;
}
/** Wait before attempt 2, 3, 4… After the last one the event stops retrying until someone asks. */
export const RETRY_SECONDS = [60, 300, 1800, 7200, 43200] as const;
/** The same event would be refused forever: no retry. */
const PERMANENT = new Set(['invalid_payload', 'invalid_dates', 'property_mismatch', 'currency_unsupported', 'multi_room_unsupported']);

export interface ProcessSummary { claimed: number; done: number; failed: number; dead: number }
/** Queue → connector → the one inbound engine (receiveRevision) → PMS. One event at a time, oldest first. */
export async function processChannelEvents(queue: ChannelQueue, store: InboundStore, connectors: ConnectorRegistry, options: { limit?: number; now?: () => Date } = {}): Promise<ProcessSummary> {
  const now = options.now ?? (() => new Date());
  const events = (await queue.claim(options.limit ?? 25)).sort((a, b) => a.id - b.id);
  const summary: ProcessSummary = { claimed: events.length, done: 0, failed: 0, dead: 0 };
  for (const event of events) {
    const fail = (error: string, permanent = false): EventResult => {
      const wait = RETRY_SECONDS[event.attempts - 1];
      return permanent || wait === undefined ? { status: 'dead', outcome: 'rejected', error, retrySeconds: 0 } : { status: 'failed', outcome: 'rejected', error, retrySeconds: wait };
    };
    let result: EventResult;
    try {
      const toRevision = connectors.get(event.channel)?.toRevision;
      const binding = toRevision ? await queue.binding(event) : null;
      if (!toRevision) result = fail('connector_unavailable');
      else if (!binding) result = fail('channel_disconnected');
      else {
        const outcome = await receiveRevision(store, binding, toRevision(event), now());
        result = outcome.status === 'rejected' ? fail(outcome.reason, PERMANENT.has(outcome.reason))
          : { status: 'done', outcome: outcome.status === 'applied' ? outcome.action : outcome.status, error: null, retrySeconds: 0 };
      }
    } catch { result = fail('processing_error'); }
    await queue.finish(event.id, result);
    summary[result.status]++;
  }
  return summary;
}

interface ConnectionRow { hotel_id: string; channel: string; environment: string; property_id: string }
/** Store an authenticated channel event for its connected hotel. A repeated event id is stored once. */
export async function enqueueChannelEvents(admin: SupabaseClient, channel: ChannelId, events: ChannelEventInput[]): Promise<{ stored: number; unrouted: number }> {
  let stored = 0, unrouted = 0;
  for (const event of events) {
    const { data, error } = await admin.from('suite_channel_connections').select('hotel_id,channel,environment,property_id').eq('channel', channel).eq('property_id', event.propertyId).is('disconnected_at', null).maybeSingle();
    if (error) throw new Error('channel connection read failed');
    const c = data as ConnectionRow | null;
    if (!c) { unrouted++; continue; }
    const write = await admin.from('suite_channel_events').upsert({ hotel_id: c.hotel_id, channel, environment: c.environment, property_id: c.property_id, external_event_id: event.externalEventId, kind: event.kind, payload: event.payload as Json }, { onConflict: 'channel,environment,property_id,external_event_id', ignoreDuplicates: true });
    if (write.error) throw new Error('channel event write failed');
    stored++;
  }
  return { stored, unrouted };
}

export function supabaseChannelQueue(admin: SupabaseClient): ChannelQueue {
  return {
    async claim(limit) {
      const { data, error } = await admin.rpc('suite_claim_channel_events', { _limit: limit });
      if (error) throw new Error('channel queue claim failed');
      return ((data ?? []) as Record<string, unknown>[]).filter(r => isChannel(r['channel'])).map(r => ({ id: Number(r['id']), hotelId: String(r['hotel_id']), channel: r['channel'] as ChannelId, environment: String(r['environment']), propertyId: String(r['property_id']), externalEventId: String(r['external_event_id']), kind: String(r['kind']), payload: (r['payload'] ?? {}) as Record<string, unknown>, attempts: Number(r['attempts']) }));
    },
    async binding(event) {
      const [connection, maps, hotel] = await Promise.all([
        admin.from('suite_channel_connections').select('property_id,environment').eq('hotel_id', event.hotelId).eq('channel', event.channel).is('disconnected_at', null).maybeSingle(),
        admin.from('suite_channel_maps').select('external_code,room_type,room_number').eq('hotel_id', event.hotelId).eq('channel', event.channel).eq('kind', 'room'),
        admin.from('hotels').select('org_owner').eq('id', event.hotelId).eq('archived', false).maybeSingle(),
      ]);
      if (connection.error || maps.error || hotel.error) throw new Error('channel binding read failed');
      if (!connection.data || !hotel.data || connection.data.property_id !== event.propertyId || connection.data.environment !== event.environment) return null;
      const roomTypes: Record<string, string> = {}, roomMappings: Record<string, string> = {};
      for (const m of maps.data) { if (m.room_number) roomMappings[m.external_code] = m.room_number; else if (m.room_type) roomTypes[m.external_code] = m.room_type; }
      const parsed = inboundBinding.safeParse({ hotelId: event.hotelId, organizationId: hotel.data.org_owner, propertyId: event.propertyId, provider: event.channel, environment: event.environment, roomTypes, roomMappings });
      return parsed.success ? parsed.data : null;
    },
    async finish(id, r) {
      const { error } = await admin.rpc('suite_finish_channel_event', { _id: id, _status: r.status, _outcome: r.outcome, _error: r.error, _retry_seconds: r.retrySeconds });
      if (error) throw new Error('channel queue finish failed');
    },
  };
}
