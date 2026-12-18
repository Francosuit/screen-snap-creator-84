import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ROLE_LABELS, type HotelRole } from "@/lib/suite/cloud";
import { rememberInvite, takeInvite } from "@/lib/suite/pending-invite";
import { useSuite } from "@/lib/suite/store";
import { authTimeout } from "@/lib/suite/auth-flow";
import { planLimitMessage } from "@/lib/suite/plans";

export const Route = createFileRoute("/invitacion")({
  validateSearch: (s: Record<string, unknown>) => ({ token: typeof s["token"] === "string" ? (s["token"] as string) : "" }),
  head: () => ({
    meta: [
      { title: "Invitación al equipo — Suite Hotel OS" },
      { name: "description", content: "Acepta tu invitación personal para unirte al equipo de un hotel." },
      { property: "og:title", content: "Invitación al equipo — Suite Hotel OS" },
      { property: "og:description", content: "Únete al equipo de tu hotel con tu propia cuenta." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Invitacion,
});

type Info = { status: string; hotel?: string; role?: HotelRole; position?: string };
const MSG: Record<string, string> = {
  invalid: "Este enlace no es válido.", revoked: "El propietario anuló esta invitación.",
  expired: "Esta invitación ha caducado. Pide un enlace nuevo.", used: "Esta invitación ya se usó.",
  wrong_email: "Esta invitación es para otro correo. Inicia sesión con el correo invitado.",
};

function Invitacion() {
  const { ready, authReady, cloud } = useSuite();
  const { token } = Route.useSearch();
  const [info, setInfo] = useState<Info | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { rememberInvite(token); }, [token]);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      const { data: s } = await authTimeout(supabase.auth.getUser());
      if (cancelled) return;
      if (!s.user || !authReady) { setInfo({ status: "signin" }); return; }
      if (!/^[0-9a-f-]{36}$/i.test(token)) { setInfo({ status: "invalid" }); return; }
      const { data, error } = await authTimeout(supabase.rpc("suite_invite_info", { _token: token }));
      if (cancelled) return;
      setInfo(error ? { status: "invalid" } : (data as Info));
    })().catch(() => { if (!cancelled) setInfo({ status: "signin" }); });
    return () => { cancelled = true; };
  }, [token, ready, authReady]);
  const signIn = () => { rememberInvite(token); window.location.assign("/login"); };
  const accept = async () => {
    if (busy || !authReady) return;
    setBusy(true); setErr("");
    try {
      const { error } = await authTimeout(supabase.rpc("suite_accept_invite", { _token: token }));
      if (error) setErr(planLimitMessage(error) ?? error.message); else { takeInvite(); window.location.assign("/"); }
    } catch (error) { setErr(error instanceof Error ? error.message : "Inténtalo de nuevo"); }
    finally { setBusy(false); }
  };
  return (
    <div className="grid min-h-screen place-items-center bg-background p-6">
      <div className="w-full max-w-md rounded-xl border bg-card p-6 shadow-sm">
        <h1 className="text-xl font-semibold">Invitación al equipo</h1>
        {!info && <p className="mt-3 text-sm text-muted-foreground">Comprobando…</p>}
        {info?.status === "signin" && <>
          <p className="mt-3 text-sm text-muted-foreground">Te han invitado a unirte al equipo de un hotel en Suite Hotel OS. Para ver los detalles y aceptar:</p>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
            <li>Inicia sesión o crea tu cuenta con <b>el mismo correo</b> al que te enviaron este enlace.</li>
            <li>Si te registras, confirma tu correo desde el email que recibirás.</li>
            <li>Volverás aquí automáticamente para ver el hotel, tu rol y aceptar.</li>
          </ol>
          <Button className="mt-4" onClick={signIn}>Iniciar sesión</Button>
        </>}
        {info?.status === "ok" && <>
          <p className="mt-3 text-sm">Te unirás a <b>{info.hotel}</b> como <b>{info.role ? ROLE_LABELS[info.role] : ""}</b>{info.position ? ` (${info.position})` : ""}.</p>
          <p className="mt-2 text-xs text-muted-foreground">Tendrás acceso solo a las secciones de ese rol. El propietario puede ajustarlas o desactivar tu acceso cuando quiera.</p>
          <Button className="mt-4" disabled={busy || !authReady || cloud === "loading"} onClick={accept}>{busy ? "Aceptando…" : "Aceptar invitación"}</Button>
          {err && <p className="mt-3 text-sm text-destructive">{err}</p>}
        </>}
        {info && MSG[info.status] && <p className="mt-3 text-sm text-muted-foreground">{MSG[info.status]}</p>}
      </div>
    </div>
  );
}
