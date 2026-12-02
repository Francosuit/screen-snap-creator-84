import type { ModuleKey } from "./staff-access";

/**
 * Commercial plan catalog and entitlement engine (pure, no I/O).
 * Single source of plan limits: never hard-code limits elsewhere.
 * Prices are null until the business fixes them (no invented prices).
 */
export type PlanKey = "starter" | "professional" | "enterprise";
export type SubscriptionStatus = "trialing" | "active" | "pending_payment" | "past_due" | "suspended" | "canceled" | "expired";

export interface PlanLimits { hotels: number | null; rooms: number | null; users: number | null; apiRequestsPerMinute: number | null }
export interface Plan {
  key: PlanKey; name: string; active: boolean;
  priceMonthlyCents: number | null; priceYearlyCents: number | null; currency: "EUR";
  limits: PlanLimits; // null = unlimited
  modules: ModuleKey[]; integrations: string[]; features: string[];
}

const CORE: ModuleKey[] = ["dashboard", "hotel", "reservas", "habitaciones", "tareas", "huespedes", "personal", "configuracion"];

export const PLAN_CATALOG: Record<PlanKey, Plan> = {
  starter: { key: "starter", name: "Starter", active: true, priceMonthlyCents: null, priceYearlyCents: null, currency: "EUR",
    limits: { hotels: 1, rooms: 20, users: 5, apiRequestsPerMinute: 30 }, modules: CORE, integrations: [], features: [] },
  professional: { key: "professional", name: "Professional", active: true, priceMonthlyCents: null, priceYearlyCents: null, currency: "EUR",
    limits: { hotels: 3, rooms: 120, users: 25, apiRequestsPerMinute: 120 }, modules: [...CORE, "control", "mensajes", "integraciones"],
    integrations: ["suite_api", "quendoo"], features: ["revenue"] },
  enterprise: { key: "enterprise", name: "Enterprise", active: true, priceMonthlyCents: null, priceYearlyCents: null, currency: "EUR",
    limits: { hotels: null, rooms: null, users: null, apiRequestsPerMinute: 600 }, modules: [...CORE, "control", "mensajes", "integraciones"],
    integrations: ["suite_api", "quendoo", "channex", "mews"], features: ["revenue", "priority_support"] },
};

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

export type Denial = "read_only" | "limit_hotels" | "limit_rooms" | "limit_users" | "module_not_included" | "integration_not_included";
export type Check = { ok: true } | { ok: false; reason: Denial };
const OK: Check = { ok: true };

const plan = (sub: Subscription) => PLAN_CATALOG[sub.planKey];
const under = (limit: number | null, current: number) => limit === null || current < limit;

export function canCreate(sub: Subscription | null, kind: "hotels" | "rooms" | "users", usage: Usage, now = new Date()): Check {
  if (accessLevel(sub, now) === "read_only") return { ok: false, reason: "read_only" };
  if (!sub) return OK;
  return under(plan(sub).limits[kind], usage[kind]) ? OK : { ok: false, reason: `limit_${kind}` };
}

export function canUseModule(sub: Subscription | null, module: ModuleKey): Check {
  if (!sub) return OK;
  return plan(sub).modules.includes(module) ? OK : { ok: false, reason: "module_not_included" };
}

export function canEnableIntegration(sub: Subscription | null, integration: string, now = new Date()): Check {
  if (accessLevel(sub, now) === "read_only") return { ok: false, reason: "read_only" };
  if (!sub) return OK;
  return plan(sub).integrations.includes(integration) ? OK : { ok: false, reason: "integration_not_included" };
}

/** Plan right AND staff permission must both allow it. */
export const moduleAllowed = (sub: Subscription | null, module: ModuleKey, staffModules: string[]) =>
  canUseModule(sub, module).ok && staffModules.includes(module);

/** Downgrade allowed only if current usage fits target limits (no data is removed to fit). */
export function canChangePlan(target: PlanKey, usage: Usage): Check {
  const p = PLAN_CATALOG[target];
  if (!p.active) return { ok: false, reason: "module_not_included" };
  for (const k of ["hotels", "rooms", "users"] as const) if (!(p.limits[k] === null || usage[k] <= p.limits[k]!)) return { ok: false, reason: `limit_${k}` };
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
