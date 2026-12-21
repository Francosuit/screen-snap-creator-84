import { createFileRoute } from "@tanstack/react-router";

const json = (body: object, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Inbound notifications from a sales channel. Nothing is read from the body until the channel's own
 * signature check passes; the event is stored first and processed from the durable queue. */
export const Route = createFileRoute("/api/public/channels/$channel")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { channelConnectors } = await import("@/lib/suite/api/connectors.server");
        const connector = channelConnectors.get(params.channel);
        if (!connector?.verifyWebhook || !connector.parseWebhook) return json({ error: "channel_not_enabled" }, 404);
        const secrets: Record<string, string> = {};
        for (const name of connector.secrets) {
          const value = process.env[name];
          if (!value) return json({ error: "channel_configuration" }, 503);
          secrets[name] = value;
        }
        const raw = await request.text();
        if (!(await connector.verifyWebhook(raw, request.headers, secrets))) return json({ error: "unauthorized" }, 401);
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { enqueueChannelEvents, processChannelEvents, supabaseChannelQueue } = await import("@/lib/suite/api/channel-events.server");
          const { supabaseInboundStore } = await import("@/lib/suite/api/inbound.server");
          const received = await enqueueChannelEvents(supabaseAdmin, connector.channel, connector.parseWebhook(raw));
          // Stored is enough to answer: a processing failure stays in the queue and is retried.
          await processChannelEvents(supabaseChannelQueue(supabaseAdmin), supabaseInboundStore(supabaseAdmin), channelConnectors).catch(() => undefined);
          return json({ received: received.stored }, 200);
        } catch {
          return json({ error: "temporary_failure" }, 503);
        }
      },
    },
  },
});
