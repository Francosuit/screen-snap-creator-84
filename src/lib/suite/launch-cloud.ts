import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { LaunchEvent, LaunchKind, LaunchStatus } from "./launch";

/** Lee el tablero con la sesión del usuario: la base decide si es administrador y qué historial puede ver. */
export const launchBoardQuery = (identity: string) => queryOptions({
  queryKey: ["launch-board", identity],
  staleTime: 30_000,
  queryFn: async (): Promise<{ admin: boolean; events: LaunchEvent[] }> => {
    const me = await supabase.from("suite_launch_admins").select("user_id").maybeSingle();
    if (me.error) throw new Error(me.error.message);
    if (!me.data) return { admin: false, events: [] };
    const ev = await supabase.from("suite_launch_events").select("id,item_key,kind,status,passed,body,next_action,actor_name,at").order("id", { ascending: false }).limit(1000);
    if (ev.error) throw new Error(ev.error.message);
    return {
      admin: true,
      events: ev.data.map((r) => ({ id: r.id, itemKey: r.item_key, kind: r.kind as LaunchKind, status: r.status as LaunchStatus | null, passed: r.passed, body: r.body, nextAction: r.next_action, actorName: r.actor_name, at: r.at })).reverse(),
    };
  },
});

export interface LaunchEntry { itemKey: string; kind: LaunchKind; status: LaunchStatus | null; passed: boolean | null; body: string; nextAction: string }
export async function addLaunchEvent(e: LaunchEntry) {
  const { data } = await supabase.auth.getSession();
  const uid = data.session?.user.id;
  if (!uid) throw new Error("Inicia sesión para actualizar el tablero.");
  const { error } = await supabase.from("suite_launch_events").insert({ item_key: e.itemKey, kind: e.kind, status: e.status, passed: e.passed, body: e.body, next_action: e.nextAction || null, actor: uid });
  if (!error) return;
  throw new Error(error.message.includes("green_needs_passed_test") ? "Para marcar verde, registra antes una prueba aprobada." : error.code === "42501" ? "Tu cuenta no puede actualizar el tablero." : "No se pudo guardar. Revisa el texto e inténtalo de nuevo.");
}
