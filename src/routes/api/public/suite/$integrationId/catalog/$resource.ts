import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/suite/$integrationId/catalog/$resource")({
  server: { handlers: {
    GET: async ({ request, params }) => {
      const root = process.env["SUITE_API_CREDENTIAL_KEY"];
      if (!root) return Response.json({ error: "credential_configuration" }, { status: 503, headers: { "Cache-Control": "no-store" } });
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { handleSuiteCatalogRead } = await import("@/lib/suite/api/suite-api.server");
      try { return await handleSuiteCatalogRead(supabaseAdmin, params.integrationId, params.resource, request, root); }
      catch { return Response.json({ error: "temporary_failure" }, { status: 503, headers: { "Cache-Control": "no-store" } }); }
    },
  } },
});