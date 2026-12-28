import type { HotelRole } from "./cloud";

/** Mirror of suite_role_modules() in the database — the database clamps and enforces it. */
export const MODULES = ["dashboard", "hotel", "reservas", "habitaciones", "control", "personal", "tareas", "huespedes", "mensajes", "integraciones", "configuracion"] as const;
export type ModuleKey = (typeof MODULES)[number];
export const MODULE_LABELS: Record<ModuleKey, string> = {
  dashboard: "Dashboard", hotel: "Hotel en vivo", reservas: "Reservas", habitaciones: "Habitaciones", control: "Control",
  personal: "Personal", tareas: "Tareas", huespedes: "Huéspedes", mensajes: "Mensajes", integraciones: "Integraciones", configuracion: "Configuración",
};
export const ROLE_MODULES: Record<HotelRole, ModuleKey[]> = {
  owner: [...MODULES], director: [...MODULES],
  reception: ["hotel", "reservas", "habitaciones", "huespedes", "mensajes", "tareas"],
  housekeeping: ["hotel", "habitaciones", "tareas"],
  maintenance: ["hotel", "habitaciones", "tareas"],
  revenue: ["dashboard", "reservas", "habitaciones", "control"],
};

/** Keeps only modules the role is allowed to have (same rule as the database) */
export const clampModules = (role: HotelRole, modules: string[]) => modules.filter((m): m is ModuleKey => (ROLE_MODULES[role] as string[]).includes(m));

export const moduleOfPath = (path: string): ModuleKey | null => {
  if (path === "/") return null; // role home panel is always available
  const m = path.slice(1) as ModuleKey;
  return (MODULES as readonly string[]).includes(m) ? m : null;
};

/** Narrows the role's menu with the person's own module list (null = everything their role allows) */
export function effectiveNav(roleNav: string[], role: HotelRole, modules: string[] | null | undefined): string[] {
  if (!modules) return roleNav;
  const allowed = new Set<string>(clampModules(role, modules));
  return roleNav.filter((p) => { const m = moduleOfPath(p); return m === null || allowed.has(m); });
}

/** Modules whose screen only holds sample content: visible in the demo, never in a real hotel. */
const DEMO_ONLY: readonly string[] = ["mensajes"];
export const isDemoOnly = (m: string) => DEMO_ONLY.includes(m);
export const liveNav = (nav: string[], real: boolean) => (real ? nav.filter((p) => !isDemoOnly(p.slice(1))) : nav);

/** Which buttons a role is offered. Mirrors the database policies, which remain the actual protection. */
export const canRunDesk = (role: string) => role === "owner" || role === "director" || role === "reception";
export const canClean = (role: string) => canRunDesk(role) || role === "housekeeping";
export const canOperateTask = (role: string, dept: string) =>
  role === "owner" || role === "director" ||
  (role === "reception" && dept !== "mantenimiento") ||
  (role === "housekeeping" && dept === "housekeeping") ||
  (role === "maintenance" && dept === "mantenimiento");

/** Existing authorized reviewers; execution and review must belong to different identities. */
export function canReviewCleaning(role: string, actor: string, cycle: { cleanedBy?: string; cleanedByUserId?: string }, uid?: string | null): boolean {
  if (!canRunDesk(role)) return false;
  if (uid && cycle.cleanedByUserId) return uid !== cycle.cleanedByUserId;
  return !!cycle.cleanedBy && actor.trim() !== cycle.cleanedBy.trim();
}
