import { describe, expect, it } from "vitest";
import { canClean, canOperateTask, canRunDesk, clampModules, effectiveNav, liveNav } from "@/lib/suite/staff-access";
import { NAV_ACCESS } from "@/lib/suite/store";

describe("staff module permissions", () => {
  it("housekeeping can never be given reservations or settings", () => {
    expect(clampModules("housekeeping", ["tareas", "reservas", "configuracion"])).toEqual(["tareas"]);
  });
  it("no custom list keeps the full menu of the role", () => {
    expect(effectiveNav(NAV_ACCESS.reception, "reception", null)).toEqual(NAV_ACCESS.reception);
  });
  it("a receptionist limited to reservations loses guests and messages but keeps their home", () => {
    const nav = effectiveNav(NAV_ACCESS.reception, "reception", ["reservas"]);
    expect(nav).toContain("/reservas"); expect(nav).toContain("/");
    expect(nav).not.toContain("/huespedes"); expect(nav).not.toContain("/mensajes");
  });
  it("sample messages stay in the demo and are not offered in a real hotel", () => {
    for (const nav of Object.values(NAV_ACCESS)) expect(liveNav(nav, true)).not.toContain("/mensajes");
    expect(liveNav(NAV_ACCESS.owner, false)).toContain("/mensajes");
  });
  it("each job is offered only the buttons the database accepts", () => {
    const jobs = ["owner", "director", "reception", "housekeeping", "maintenance", "revenue"];
    expect(jobs.filter(canRunDesk)).toEqual(["owner", "director", "reception"]);
    expect(jobs.filter(canClean)).toEqual(["owner", "director", "reception", "housekeeping"]);
    expect(jobs.filter((r) => canOperateTask(r, "mantenimiento"))).toEqual(["owner", "director", "maintenance"]);
    expect(jobs.filter((r) => canOperateTask(r, "housekeeping"))).toEqual(["owner", "director", "reception", "housekeeping"]);
  });
});
