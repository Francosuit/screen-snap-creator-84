import { z } from "zod";
import { MODULES } from "./staff-access";
import type { Plan, PlanCatalog } from "./plans";

const positiveLimit = z.number().int().positive().nullable();
const price = z.number().int().nonnegative().nullable();
/** Validates the persisted definition, including essential Hotel en Vivo. */
export const planRowSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/), name: z.string().trim().min(1).max(100),
  description: z.string(), active: z.boolean(), display_order: z.number().int(),
  currency: z.literal("EUR"), price_monthly_cents: price, price_yearly_cents: price,
  max_hotels: positiveLimit, max_rooms: positiveLimit, max_users: positiveLimit,
  api_requests_per_minute: positiveLimit,
  modules: z.array(z.enum(MODULES)).refine(modules => modules.includes("hotel"), "Hotel en Vivo is essential"),
  integrations: z.array(z.string()), features: z.array(z.string()), commercial_terms: z.string(),
  included_hotels: z.number().int().positive(),
  additional_hotel_price_monthly_cents: price, additional_hotel_price_yearly_cents: price,
}).refine(row => row.max_hotels === null || row.included_hotels <= row.max_hotels, "Included hotels exceed capacity");

export function parsePlan(row: unknown): Plan {
  const p = planRowSchema.parse(row);
  return {
    key: p.key, name: p.name, description: p.description, active: p.active, displayOrder: p.display_order,
    currency: p.currency, priceMonthlyCents: p.price_monthly_cents, priceYearlyCents: p.price_yearly_cents,
    limits: { hotels: p.max_hotels, rooms: p.max_rooms, users: p.max_users, apiRequestsPerMinute: p.api_requests_per_minute },
    modules: p.modules, integrations: p.integrations, features: p.features, commercialTerms: p.commercial_terms,
    includedHotels: p.included_hotels, additionalHotelPriceMonthlyCents: p.additional_hotel_price_monthly_cents,
    additionalHotelPriceYearlyCents: p.additional_hotel_price_yearly_cents,
  };
}

export function parsePlanCatalog(rows: unknown[]): PlanCatalog {
  const plans = rows.map(parsePlan);
  if (new Set(plans.map(p => p.key)).size !== plans.length) throw new Error("Duplicate catalog key");
  return Object.fromEntries(plans.map(p => [p.key, p]));
}