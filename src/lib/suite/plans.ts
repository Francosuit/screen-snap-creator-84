import type { ModuleKey } from "./staff-access";

/**
 * Pure entitlement rules. Definitions come from suite_plans, never a fallback catalog.
 * Inject a freshly read catalog; no subscription always retains legacy access.
 */
export type PlanKey = "starter" | "professional" | "enterprise";
export type SubscriptionStatus = "trialing" | "active" | "pending_payment" | "past_due" | "suspended" | "canceled" | "expired";

export interface PlanLimits { hotels: number | null; rooms: number | null; users: number | null; apiRequestsPerMinute: number | null }
export interface Plan {
  key: string; name: string; description: string; active: boolean; displayOrder: number;
  priceMonthlyCents: number | null; priceYearlyCents: number | null; currency: "EUR";
  limits: PlanLimits; // null = unlimited
  modules: ModuleKey[]; integrations: string[]; features: string[];
  commercialTerms: string; includedHotels: number;
  additionalHotelPriceMonthlyCents: number | null; additionalHotelPriceYearlyCents: number | null;
}
export type PlanCatalog = Readonly<Record<string, Plan>>;

export interface Subscription { planKey: PlanKey; status: SubscriptionStatus; trialEndsAt?: string | null; currentPeriodEnd?: string | null }
export interface Usage { hotels: number; rooms: number; users: number }

/** States that keep full operation. Suspended/expired/etc. become read-only — data is never deleted. */
const OPERATIONAL: SubscriptionStatus[] = ["trialing", "active", "pending_payment", "past_due"];

export type Access = "full" | "read_only";
/** No subscription = legacy/existing org: keeps full access with no limits (never auto-restricted). */
export function accessLevel(sub: Subscription | null, now = new Date()): Access {
  if (!sub) return "full";
  if (sub.status === "trialing" && sub.trialEndsAt && new Date(sub.trialEndsAt) < now) return "read_only";
  return OPERATIONAL.includes(sub.status) ? "full" : "read_only";
}

export type Denial = "read_only" | "limit_hotels" | "limit_rooms" | "limit_users" | "module_not_included" | "integration_not_included" | "plan_unavailable";
export type Check = { ok: true } | { ok: false; reason: Denial };
const OK: Check = { ok: true };

const under = (limit: number | null, current: number) => limit === null || current < limit;

export function canCreate(sub: Subscription | null, kind: "hotels" | "rooms" | "users", usage: Usage, catalog: PlanCatalog, now = new Date()): Check {
  if (accessLevel(sub, now) === "read_only") return { ok: false, reason: "read_only" };
  if (!sub) return OK;
  const p = catalog[sub.planKey];
  if (!p) return { ok: false, reason: "plan_unavailable" };
  return under(p.limits[kind], usage[kind]) ? OK : { ok: false, reason: `limit_${kind}` };
}

export function canUseModule(sub: Subscription | null, module: ModuleKey, catalog: PlanCatalog): Check {
  if (!sub) return OK;
  const p = catalog[sub.planKey];
  if (!p) return { ok: false, reason: "plan_unavailable" };
  return p.modules.includes(module) ? OK : { ok: false, reason: "module_not_included" };
}

export function canEnableIntegration(sub: Subscription | null, integration: string, catalog: PlanCatalog, now = new Date()): Check {
  if (accessLevel(sub, now) === "read_only") return { ok: false, reason: "read_only" };
  if (!sub) return OK;
  const p = catalog[sub.planKey];
  if (!p) return { ok: false, reason: "plan_unavailable" };
  return p.integrations.includes(integration) ? OK : { ok: false, reason: "integration_not_included" };
}

/** Plan right AND staff permission must both allow it. */
export const moduleAllowed = (sub: Subscription | null, module: ModuleKey, staffModules: string[], catalog: PlanCatalog) =>
  canUseModule(sub, module, catalog).ok && staffModules.includes(module);

/** Downgrade allowed only if current usage fits target limits (no data is removed to fit). */
export function canChangePlan(target: string, usage: Usage, catalog: PlanCatalog): Check {
  const p = catalog[target];
  if (!p?.active) return { ok: false, reason: "plan_unavailable" };
  for (const k of ["hotels", "rooms", "users"] as const) {
    const limit = p.limits[k];
    if (limit !== null && usage[k] > limit) return { ok: false, reason: `limit_${k}` };
  }
  return OK;
}

const TRANSITIONS: Record<SubscriptionStatus, SubscriptionStatus[]> = {
  trialing: ["active", "pending_payment", "canceled", "expired"],
  active: ["pending_payment", "past_due", "suspended", "canceled"],
  pending_payment: ["active", "past_due", "canceled"],
  past_due: ["active", "suspended", "canceled"],
  suspended: ["active", "canceled"],
  canceled: ["active"], // reactivation
  expired: ["active"],
};
export const canTransition = (from: SubscriptionStatus, to: SubscriptionStatus) => TRANSITIONS[from].includes(to);

const LIMIT_NOUN = { hotels: "hoteles", rooms: "habitaciones", users: "usuarios" } as const;
/** The database refuses a write over the plan limit with `plan_limit_<kind>`; this is the text for the screen.
 * Returns null for any other error, so callers keep their own message. */
export function planLimitMessage(error: unknown): string | null {
  const text = typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;
  const kind = typeof text === "string" ? /plan_limit_(hotels|rooms|users)/.exec(text)?.[1] : undefined;
  if (kind !== "hotels" && kind !== "rooms" && kind !== "users") return null;
  return `Tu plan ha alcanzado el máximo de ${LIMIT_NOUN[kind]}. Amplía el plan para añadir más.`;
}
