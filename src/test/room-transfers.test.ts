import { describe, expect, it } from "vitest";
import type { Reservation, Room } from "@/lib/suite/data";
import { checkStayChange } from "@/lib/suite/data";
import { roomIntervals, occupiesRange } from "@/lib/suite/occupancy";
import { availableRooms, checkReservationEdit } from "@/lib/suite/reservations";
import { reservationSnapshot, distributionSnapshot } from "@/lib/suite/api/pms";
import { roomRevenueForOffsets } from "@/lib/suite/revenue";

const rooms: Room[] = ["101", "102", "103"].map(number => ({ number, floor: 1, type: "Doble", hk: "clean", oos: false, rate: 100, capacity: 2 }));
const r: Reservation = { id: "R", guestId: "G", room: "103", inDay: 0, outDay: 6, createdDay: 0, eta: "—", pax: 2, channel: "Recepción", amount: 601.50, status: "confirmed", stay: "inhouse", notes: "",
  transfers: [
    { id: "m1", fromRoom: "101", toRoom: "102", day: 2, at: "2026-11-12T08:00:00Z", reason: "Ruido", userId: "U", actor: "Recepción" },
    { id: "m2", fromRoom: "102", toRoom: "103", day: 4, at: "2026-11-14T08:00:00Z", reason: "Avería", userId: "U", actor: "Recepción" },
  ] };
describe("one reservation across room transfers", () => {
  it("retains origin, intermediate and current room-night intervals", () => {
    expect(roomIntervals(r)).toEqual([{ room: "101", from: 0, to: 2 }, { room: "102", from: 2, to: 4 }, { room: "103", from: 4, to: 6 }]);
    expect(r.id).toBe("R"); expect(r.inDay).toBe(0);
  });
  it("releases the origin from transfer day, without freeing past occupied nights", () => {
    expect(occupiesRange(r, "101", 1, 2)).toBe(true);
    expect(occupiesRange(r, "101", 2, 3)).toBe(false);
    expect(availableRooms([r], rooms, 2, 3).map(x => x.number)).toEqual(["101", "103"]);
  });
  it("allows same-day turnover and several moves on the same day without duplicate nights", () => {
    expect(roomIntervals({ ...r, transfers: r.transfers!.map(m => ({ ...m, day: 2 })) })).toEqual([{ room: "101", from: 0, to: 2 }, { room: "103", from: 2, to: 6 }]);
    expect(availableRooms([r], rooms, 6, 7)).toHaveLength(3);
  });
  it("does not block rooms for closed or cancelled bookings", () => {
    expect(availableRooms([{ ...r, status: "cancelled" }], rooms, 0, 6)).toHaveLength(3);
    expect(availableRooms([{ ...r, stay: "finished" }], rooms, 0, 6)).toHaveLength(3);
  });
  it("date edits validate the effective destination interval, not the original arrival", () => {
    const old: Reservation = { ...r, id: "OLD", room: "103", transfers: [], inDay: 0, outDay: 4, stay: "none" };
    expect(checkReservationEdit([r, old], rooms, r.id, { room: "103", inDay: 0, outDay: 7, pax: 2, notes: "" }, 4)).toEqual({ amount: 701.75, moved: false });
    expect(checkStayChange([r, old], r.id, 7, 100.25, 4)).toEqual({ amount: 701.75 });
  });
  it("rejects extending over a later occupant and shortening before the final transfer", () => {
    const next = { ...r, id: "NEXT", transfers: [], inDay: 6, outDay: 8 };
    expect(checkStayChange([r, next], r.id, 7, 100, 4)).toEqual({ error: "Choca con la reserva NEXT" });
    expect(checkStayChange([r], r.id, 4, 100, 4)).toEqual({ error: "La salida debe ser posterior al último traslado" });
  });
  it("distribution and PMS use the same occupancy and never export transfer actors/reasons", () => {
    expect(distributionSnapshot([r], rooms, "2026-11-12").map(x => x.available)).toEqual([true, false, true]);
    const dto = reservationSnapshot(r);
    expect(dto.roomStays).toHaveLength(3);
    expect(JSON.stringify(dto)).not.toContain("Ruido"); expect(JSON.stringify(dto)).not.toContain("userId");
  });
  it("a transfer chain does not duplicate the contracted revenue or sold nights", () => {
    expect(roomRevenueForOffsets([r], 0, 6)).toEqual({ revenue: 601.5, roomNights: 6 });
  });
});