import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { parsePlanCatalog } from "./plan-catalog";
import type { PlanCatalog } from "./plans";

/** Read through the supplied authenticated client (RLS). No admin client or public endpoint. */
export async function readPlanCatalog(client: SupabaseClient<Database>): Promise<PlanCatalog> {
  const rows: unknown[] = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from("suite_plans")
      .select("key,name,description,active,display_order,currency,price_monthly_cents,price_yearly_cents,max_hotels,max_rooms,max_users,api_requests_per_minute,modules,integrations,features,commercial_terms,included_hotels,additional_hotel_price_monthly_cents,additional_hotel_price_yearly_cents")
      .order("display_order").order("key").range(offset, offset + pageSize - 1);
    if (error) throw new Error("No se pudo leer el catálogo comercial", { cause: error });
    if (!data) throw new Error("El catálogo comercial no devolvió datos");
    rows.push(...data);
    if (data.length < pageSize) return parsePlanCatalog(rows);
  }
}