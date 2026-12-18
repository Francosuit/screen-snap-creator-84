import { describe, expect, it } from "vitest";
import { accessLevel, canChangePlan, canCreate, canEnableIntegration, canTransition, canUseModule, moduleAllowed, planLimitMessage } from "@/lib/suite/plans";
import { parsePlanCatalog } from "@/lib/suite/plan-catalog";
import { planRowFixture } from "./plan-fixture";

const catalog = parsePlanCatalog([
  planRowFixture,
  { ...planRowFixture, key: "professional", max_hotels: 3, modules: ["hotel", "control"], integrations: ["booking"] },
  { ...planRowFixture, key: "enterprise", max_hotels: null, max_rooms: null, max_users: null },
]);

const u = { hotels: 1, rooms: 20, users: 3 };
const starter = { planKey: "starter" as const, status: "active" as const };

describe("plan entitlements", () => {
  it("existing orgs without subscription are never restricted", () => {
    expect(accessLevel(null)).toBe("full");
    expect(canCreate(null, "hotels", { hotels: 99, rooms: 999, users: 99 }, {}).ok).toBe(true);
    expect(canEnableIntegration(null, "mews", {}).ok).toBe(true);
  });
  it("one-hotel plan blocks a second hotel", () => expect(canCreate(starter, "hotels", u, catalog)).toEqual({ ok: false, reason: "limit_hotels" }));
  it("20-room plan blocks the 21st room", () => {
    expect(canCreate(starter, "rooms", { ...u, rooms: 19 }, catalog).ok).toBe(true);
    expect(canCreate(starter, "rooms", u, catalog)).toEqual({ ok: false, reason: "limit_rooms" });
  });
  it("blocks integrations not included", () => {
    expect(canEnableIntegration(starter, "booking", catalog)).toEqual({ ok: false, reason: "integration_not_included" });
    expect(canEnableIntegration({ ...starter, planKey: "professional" }, "booking", catalog).ok).toBe(true);
  });
  it("suspension is read-only without blocking reads; reactivation restores", () => {
    const s = { ...starter, status: "suspended" as const };
    expect(accessLevel(s)).toBe("read_only");
    expect(canCreate(s, "users", u, catalog)).toEqual({ ok: false, reason: "read_only" });
    expect(canTransition("suspended", "active")).toBe(true);
    expect(accessLevel({ ...s, status: "active" })).toBe("full");
  });
  it("expired trial becomes read-only", () =>
    expect(accessLevel({ planKey: "starter", status: "trialing", trialEndsAt: "2026-01-01" }, new Date("2026-02-01"))).toBe("read_only"));
  it("plan and staff permission must both allow a module", () => {
    expect(canUseModule(starter, "control", catalog).ok).toBe(false);
    expect(moduleAllowed({ ...starter, planKey: "professional" }, "control", ["control"], catalog)).toBe(true);
    expect(moduleAllowed({ ...starter, planKey: "professional" }, "control", ["tareas"], catalog)).toBe(false);
  });
  it("downgrade refused when usage exceeds target", () => {
    expect(canChangePlan("starter", { hotels: 2, rooms: 10, users: 2 }, catalog)).toEqual({ ok: false, reason: "limit_hotels" });
    expect(canChangePlan("enterprise", { hotels: 50, rooms: 900, users: 90 }, catalog).ok).toBe(true);
  });
  it("invalid transitions rejected", () => expect(canTransition("expired", "suspended")).toBe(false));
  it("no invented prices", () => Object.values(catalog).forEach((p) => expect(p.priceMonthlyCents).toBeNull()));
  it("edited catalog limits immediately drive the same engine", () => {
    const edited = parsePlanCatalog([{ ...planRowFixture, max_rooms: 21 }]);
    expect(canCreate(starter, "rooms", u, edited).ok).toBe(true);
    expect(canCreate(starter, "rooms", u, catalog).ok).toBe(false);
  });
  it("deactivation prevents new selection, not existing subscription reads", () => {
    const inactive = parsePlanCatalog([{ ...planRowFixture, active: false }]);
    expect(canChangePlan("starter", u, inactive)).toEqual({ ok: false, reason: "plan_unavailable" });
    expect(canUseModule(starter, "hotel", inactive).ok).toBe(true);
  });
  it("missing catalog cannot silently provide unlimited subscribed access", () => {
    expect(canCreate(starter, "rooms", u, {})).toEqual({ ok: false, reason: "plan_unavailable" });
    expect(canUseModule(starter, "hotel", {})).toEqual({ ok: false, reason: "plan_unavailable" });
  });
  it("every hotel includes the essential live module", () => {
    expect(() => parsePlanCatalog([{ ...planRowFixture, modules: ["reservas"] }])).toThrow();
    expect(catalog["professional"]?.modules).toContain("hotel");
  });
  it("additional hotel supplements remain undecided and independent of capacity", () => {
    expect(catalog["professional"]?.includedHotels).toBe(1);
    expect(catalog["professional"]?.additionalHotelPriceMonthlyCents).toBeNull();
    expect(catalog["professional"]?.additionalHotelPriceYearlyCents).toBeNull();
  });
  it("turns a database plan-limit refusal into a clear message and leaves other errors alone", () => {
    expect(planLimitMessage({ message: "plan_limit_rooms" })).toBe("Tu plan ha alcanzado el máximo de habitaciones. Amplía el plan para añadir más.");
    expect(planLimitMessage(new Error("plan_limit_hotels"))).toContain("hoteles");
    expect(planLimitMessage("plan_limit_users")).toContain("usuarios");
    expect(planLimitMessage({ message: "permission denied" })).toBeNull();
    expect(planLimitMessage(null)).toBeNull();
  });
});
