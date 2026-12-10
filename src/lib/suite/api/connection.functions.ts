import { createServerFn } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { connectionHotelInput } from './connection-contracts';

/** Channel Manager status for a hotel the caller may administer (owner/director, checked in the database). */
export const inspectChannelManager = createServerFn({ method: 'POST' })
  .middleware([requireSupabaseAuth])
  .inputValidator(connectionHotelInput)
  .handler(async ({ data, context }) => {
    setResponseHeader('Cache-Control', 'no-store');
    const { authorizeConnectionHotel, hotelAccessReader, channelManagerStatus } = await import('./connection.server');
    const hotel = await authorizeConnectionHotel(hotelAccessReader(context.supabase), data.hotelId, context.userId);
    return channelManagerStatus(hotel);
  });
