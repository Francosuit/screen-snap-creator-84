import { describe, expect, it } from "vitest";
import { accessLevel, canChangePlan, canCreate, canEnableIntegration, canTransition, canUseModule, moduleAllowed, PLAN_CATALOG } from "@/lib/suite/plans";

const u = { hotels: 1, rooms: 20, users: 3 };
const starter = { planKey: "starter" as const, status: "active" as const };

describe("plan entitlements", () => {
  it("existing orgs without subscription are never restricted", () => {
    expect(accessLevel(null)).toBe("full");
    expect(canCreate(null, "hotels", { hotels: 99, rooms: 999, users: 99 }).ok).toBe(true);
    expect(canEnableIntegration(null, "mews").ok).toBe(true);
  });
  it("one-hotel plan blocks a second hotel", () => expect(canCreate(starter, "hotels", u)).toEqual({ ok: false, reason: "limit_hotels" }));
  it("20-room plan blocks the 21st room", () => {
    expect(canCreate(starter, "rooms", { ...u, rooms: 19 }).ok).toBe(true);
    expect(canCreate(starter, "rooms", u)).toEqual({ ok: false, reason: "limit_rooms" });
  });
  it("blocks integrations not included", () => {
    expect(canEnableIntegration(starter, "quendoo")).toEqual({ ok: false, reason: "integration_not_included" });
    expect(canEnableIntegration({ ...starter, planKey: "professional" }, "quendoo").ok).toBe(true);
  });
  it("suspension is read-only without blocking reads; reactivation restores", () => {
    const s = { ...starter, status: "suspended" as const };
    expect(accessLevel(s)).toBe("read_only");
    expect(canCreate(s, "users", u)).toEqual({ ok: false, reason: "read_only" });
    expect(canTransition("suspended", "active")).toBe(true);
    expect(accessLevel({ ...s, status: "active" })).toBe("full");
  });
  it("expired trial becomes read-only", () =>
    expect(accessLevel({ planKey: "starter", status: "trialing", trialEndsAt: "2026-01-01" }, new Date("2026-02-01"))).toBe("read_only"));
  it("plan and staff permission must both allow a module", () => {
    expect(canUseModule(starter, "control").ok).toBe(false);
    expect(moduleAllowed({ ...starter, planKey: "professional" }, "control", ["control"])).toBe(true);
    expect(moduleAllowed({ ...starter, planKey: "professional" }, "control", ["tareas"])).toBe(false);
  });
  it("downgrade refused when usage exceeds target", () => {
    expect(canChangePlan("starter", { hotels: 2, rooms: 10, users: 2 })).toEqual({ ok: false, reason: "limit_hotels" });
    expect(canChangePlan("enterprise", { hotels: 50, rooms: 900, users: 90 }).ok).toBe(true);
  });
  it("invalid transitions rejected", () => expect(canTransition("expired", "suspended")).toBe(false));
  it("no invented prices", () => Object.values(PLAN_CATALOG).forEach((p) => expect(p.priceMonthlyCents).toBeNull()));
});
