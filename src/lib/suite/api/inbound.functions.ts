import { createServerFn } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { connectionHotelInput } from './connection-contracts';
import { CHANNEL_NAMES, isChannel } from './distribution';
import type { InboundStatus, SyncLogEntry } from './inbound-contracts';

/** Synchronization history of bookings received from sales channels. Entries written before
 * Suite ran its own channel manager stay readable as history under a retired-provider label. */
export const inboundStatus = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator(connectionHotelInput)
  .handler(async ({ data, context }): Promise<InboundStatus> => {
    setResponseHeader('Cache-Control', 'no-store');
    const { authorizeConnectionHotel, hotelAccessReader } = await import('./connection.server');
    const hotel = await authorizeConnectionHotel(hotelAccessReader(context.supabase), data.hotelId, context.userId);
    // Read with the caller's own permissions (owner/director RLS on audit_log).
    const { data: rows, error } = await context.supabase.from('audit_log').select('at,action,entity,entity_key,after').eq('hotel_id', hotel.id).in('entity', ['channel_sync', 'quendoo_sync']).order('at', { ascending: false }).limit(25);
    if (error) throw new Error('No se pudo leer el historial de sincronización.');
    const field = (o: unknown, k: string) => { const v = (o as Record<string, unknown> | null)?.[k]; return typeof v === 'string' || typeof v === 'number' ? String(v) : null; };
    const source = (entity: string, after: unknown) => { const p = field(after, 'provider'); return entity === 'channel_sync' && isChannel(p) ? CHANNEL_NAMES[p] : 'Proveedor retirado'; };
    const log: SyncLogEntry[] = rows.map(r => ({ at: r.at, source: source(r.entity, r.after), status: r.action, revisionId: r.entity_key, bookingCode: field(r.after, 'bookingCode'), revisionType: field(r.after, 'revisionType'), reservationId: field(r.after, 'reservationId'), room: field(r.after, 'room'), reason: field(r.after, 'reason'), action: field(r.after, 'action') }));
    return { log };
  });
