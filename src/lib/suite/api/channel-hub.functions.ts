import { createServerFn } from '@tanstack/react-start';
import { setResponseHeader } from '@tanstack/react-start/server';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { hubChannelInput, hubConnectInput, hubErrorMessage, hubHotelInput, hubMapInput } from './channel-hub';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChannelHubOverview } from './channel-hub';

// The hub's database functions are not in the generated types until their migration is applied.
const db = (context: { supabase: unknown }) => context.supabase as SupabaseClient;

// Every call runs with the caller's own session: the database decides who may read or change a hotel's channels.
const done = (error: { message: string } | null) => { if (error) throw new Error(hubErrorMessage(error.message)); return { ok: true as const }; };

export const getChannelHub = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(hubHotelInput)
  .handler(async ({ data, context }): Promise<ChannelHubOverview> => {
    setResponseHeader('Cache-Control', 'no-store');
    const { data: overview, error } = await db(context).rpc('suite_channel_overview', { _hotel: data.hotelId });
    if (error || !overview) throw new Error(hubErrorMessage(error?.message));
    return overview as unknown as ChannelHubOverview;
  });
export const connectChannel = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(hubConnectInput)
  .handler(async ({ data, context }) => done((await db(context).rpc('suite_channel_connect', { _hotel: data.hotelId, _channel: data.channel, _property: data.propertyId, _property_name: data.propertyName, _environment: 'production' })).error));
export const disconnectChannel = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(hubChannelInput)
  .handler(async ({ data, context }) => done((await db(context).rpc('suite_channel_disconnect', { _hotel: data.hotelId, _channel: data.channel })).error));
export const setChannelMap = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(hubMapInput)
  .handler(async ({ data, context }) => done((await db(context).rpc('suite_channel_set_map', { _hotel: data.hotelId, _channel: data.channel, _kind: data.kind, _code: data.externalCode, _name: data.externalName, _room_type: data.roomType, _room_number: data.roomNumber })).error));
export const retryChannelEvents = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth]).inputValidator(hubChannelInput)
  .handler(async ({ data, context }) => done((await db(context).rpc('suite_channel_retry_events', { _hotel: data.hotelId, _channel: data.channel })).error));
