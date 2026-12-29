import type { Reservation, Room } from "./data";
import { stayAmount } from "./data";
import { avgNightly } from "./revenue";
import { occupiesRange, roomIntervals } from "./occupancy";

/** One persisted event in a reservation's own history. */
export interface ResEvent { at: string; day: number; actor: string; text: string }

/** Active reservations block a room; cancelled, no-show and finished ones never do. */
export const blocksRoom = (r: Reservation) => r.status === "confirmed" && r.stay !== "finished";

export function canCancel(r: Reservation): boolean { return r.status === "confirmed" && r.stay === "none"; }
/** No-show only once the arrival day has come and the guest never checked in. */
export function canNoShow(r: Reservation, today: number): boolean { return canCancel(r) && r.inDay <= today; }

/** Rooms free for the whole range [inDay, outDay), optionally ignoring one reservation. */
export function availableRooms(list: Reservation[], rooms: Room[], inDay: number, outDay: number, ignoreId?: string): Room[] {
  if (!Number.isInteger(inDay) || !Number.isInteger(outDay) || outDay <= inDay) return [];
  return rooms.filter((rm) => !rm.oos && !list.some((x) => x.id !== ignoreId && occupiesRange(x, rm.number, inDay, outDay)));
}

export interface ResEdit { room: string; inDay: number; outDay: number; pax: number; notes: string; transferReason?: string }

/** Validates a full reservation edit. In-house stays keep their arrival; a room change then means a move from today. */
export function checkReservationEdit(list: Reservation[], rooms: Room[], id: string, e: ResEdit, today: number): { amount: number; moved: boolean } | { error: string } {
  const r = list.find((x) => x.id === id);
  if (!r) return { error: "Reserva no encontrada" };
  if (!blocksRoom(r)) return { error: "Esta reserva ya no se puede modificar" };
  if (![e.inDay, e.outDay, e.pax].every(Number.isInteger) || e.pax < 1) return { error: "Revisa fechas y número de huéspedes" };
  if (r.stay === "inhouse" && e.inDay !== r.inDay) return { error: "La entrada de una estancia en curso no se puede cambiar" };
  if (r.stay === "none" && e.inDay < today) return { error: "La entrada no puede ser anterior a hoy" };
  if (e.outDay <= e.inDay) return { error: "La estancia debe tener al menos 1 noche" };
  if (e.outDay < today || (r.stay === "inhouse" && e.outDay <= today && e.room !== r.room)) return { error: "La salida no puede ser anterior a hoy" };
  const room = rooms.find((x) => x.number === e.room);
  if (!room || room.oos) return { error: "Habitación no disponible" };
  if (room.capacity && e.pax > room.capacity) return { error: `La habitación ${room.number} admite ${room.capacity} personas` };
  const moved = e.room !== r.room;
  // A move mid-stay only needs the new room from today on.
  const from = r.stay === "inhouse" && moved ? today : e.inDay;
  if (r.transfers?.length && e.outDay <= (r.transfers.at(-1)?.day ?? r.inDay)) return { error: "La salida debe ser posterior al último traslado" };
  const intervals = moved ? [{ room: e.room, from, to: e.outDay }] : roomIntervals({ ...r, inDay: e.inDay, outDay: e.outDay });
  const clash = list.find((x) => x.id !== id && intervals.some(i => occupiesRange(x, i.room, i.from, i.to)));
  if (clash) return { error: `Habitación ${e.room} ocupada: choca con ${clash.id}` };
  const nights = e.outDay - e.inDay;
  // Notes/pax edits must not reprice the stay; retain fractional nightly averages on date changes.
  const amount = !moved && nights === r.outDay - r.inDay ? r.amount
    : stayAmount(moved ? room.rate : avgNightly(r), nights);
  return { amount, moved };
}

export const withEvent = (r: Reservation, ev: ResEvent): Reservation => ({ ...r, history: [...(r.history ?? []), ev] });
