import { describe, expect, it } from "vitest";
import { LAUNCH_ITEMS, blockSummary, canMarkGreen, itemState, launchSummary, type LaunchEvent } from "@/lib/suite/launch";

const item = LAUNCH_ITEMS.find((i) => i.key === "hk-start")!;
let id = 0;
const ev = (p: Partial<LaunchEvent>): LaunchEvent => ({ id: ++id, itemKey: "hk-start", kind: "note", status: null, passed: null, body: "x", nextAction: null, actorName: "", at: "2026-12-25T10:00:00Z", ...p });

describe("tablero de lanzamiento", () => {
  it("usa claves únicas y cubre los cinco bloques", () => {
    expect(new Set(LAUNCH_ITEMS.map((i) => i.key)).size).toBe(LAUNCH_ITEMS.length);
    expect([...new Set(LAUNCH_ITEMS.map((i) => i.block))].sort()).toEqual([1, 2, 3, 4, 5]);
  });
  it("no permite verde sin una prueba aprobada", () => {
    expect(canMarkGreen(itemState(item, []))).toBe(false);
    expect(canMarkGreen(itemState(item, [ev({ kind: "test", passed: false })]))).toBe(false);
    expect(canMarkGreen(itemState(item, [ev({ kind: "test", passed: true })]))).toBe(true);
  });
  it("una prueba fallida posterior retira el verde", () => {
    const st = itemState(item, [ev({ kind: "test", passed: true }), ev({ kind: "status", status: "green" }), ev({ kind: "test", passed: false })]);
    expect(st.status).toBe("yellow");
  });
  it("un bloqueo se muestra en rojo hasta retirarlo", () => {
    const blocked = [ev({ kind: "test", passed: true }), ev({ kind: "status", status: "green" }), ev({ kind: "block" })];
    expect(itemState(item, blocked).status).toBe("red");
    expect(itemState(item, [...blocked, ev({ kind: "unblock" })]).status).toBe("green");
  });
  it("el avance cuenta solo funcionalidades en verde de los bloques 1 a 4", () => {
    const base = launchSummary([]);
    const core = LAUNCH_ITEMS.filter((i) => i.block <= 4);
    expect(base.total).toBe(core.length);
    expect(base.done).toBe(core.filter((i) => i.base === "green").length);
    expect(base.percent).toBe(Math.round((base.done / base.total) * 100));
    const after = launchSummary([ev({ kind: "test", passed: true }), ev({ kind: "status", status: "green" })]);
    expect(after.done).toBe(base.done + 1);
    expect(blockSummary(1, []).status).not.toBe("green");
    expect(base.closedBlocks).toBe(0);
  });
});
