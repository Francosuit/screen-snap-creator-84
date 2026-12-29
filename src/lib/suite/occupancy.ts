import type { Reservation } from "./data";

/** Room-night intervals, derived from the immutable transfer chain. No second inventory. */
export function roomIntervals(r: Reservation): { room: string; from: number; to: number }[] {
  const intervals: { room: string; from: number; to: number }[] = [];
  let room = r.transfers?.[0]?.fromRoom ?? r.room;
  let from = r.inDay;
  for (const move of r.transfers ?? []) {
    if (move.day > from) intervals.push({ room, from, to: move.day });
    room = move.toRoom; from = move.day;
  }
  if (r.outDay > from) intervals.push({ room, from, to: r.outDay });
  return intervals;
}

export function occupiesRange(r: Reservation, room: string, from: number, to: number): boolean {
  return r.status === "confirmed" && r.stay !== "finished" &&
    roomIntervals(r).some(i => i.room === room && i.from < to && from < i.to);
}