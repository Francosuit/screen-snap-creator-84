import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authTimeout } from "@/lib/suite/auth-flow";
import { passwordProblem } from "@/lib/suite/password";
import { endRecoveryVisit, isRecoveryVisit, recoveryLinkFailed } from "@/lib/suite/recovery";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Nueva contraseña — Suite Hotel OS" },
      { name: "description", content: "Elige una contraseña nueva para volver a entrar en Suite Hotel OS." },
      { name: "robots", content: "noindex" },
      { property: "og:title", content: "Nueva contraseña — Suite Hotel OS" },
      { property: "og:description", content: "Elige una contraseña nueva para volver a entrar en Suite Hotel OS." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ResetPassword,
});

type Phase = "checking" | "form" | "invalid";

function ResetPassword() {
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>("checking");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    if (recoveryLinkFailed() || !isRecoveryVisit()) { setPhase("invalid"); return; }
    // The link signs the visitor in; only then can the password be replaced.
    const check = async () => {
      const { data } = await supabase.auth.getSession();
      if (live && data.session) setPhase("form");
    };
    void check();
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => { if (live && session) setPhase("form"); });
    const giveUp = setTimeout(() => { if (live) setPhase((p) => (p === "checking" ? "invalid" : p)); }, 10000);
    return () => { live = false; sub.subscription.unsubscribe(); clearTimeout(giveUp); };
  }, []);

  const problem = passwordProblem(password) ?? (password !== repeat ? "Las dos contraseñas no coinciden." : null);
  const save = async () => {
    if (busy || problem) return;
    setBusy(true); setError("");
    try {
      const { error: failure } = await authTimeout(supabase.auth.updateUser({ password }));
      if (failure) {
        setError(failure.code === "weak_password" ? "Esa contraseña es demasiado débil o aparece en filtraciones conocidas. Elige otra." : failure.code === "same_password" ? "Elige una contraseña distinta de la anterior." : failure.message);
        return;
      }
      endRecoveryVisit();
      toast.success("Contraseña cambiada", { description: "Ya puedes usar tu nueva contraseña." });
      navigate({ to: "/", replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar. Inténtalo de nuevo.");
    } finally { setBusy(false); }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-md space-y-5">
        <div><p className="text-sm font-semibold tracking-[0.2em]">SUITE SOLUTIONS</p><h1 className="mt-2 text-2xl font-semibold">Nueva contraseña</h1></div>
        {phase === "checking" && <p role="status" className="text-sm text-muted-foreground">Comprobando tu enlace…</p>}
        {phase === "invalid" && <div className="space-y-4" role="alert">
          <p className="text-sm text-muted-foreground">Este enlace no es válido, ya se usó o ha caducado. Pide uno nuevo desde la pantalla de acceso.</p>
          <Button asChild className="w-full"><Link to="/login">Volver al acceso</Link></Button>
        </div>}
        {phase === "form" && <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="space-y-1.5"><Label htmlFor="new-password">Contraseña nueva</Label><Input id="new-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="repeat-password">Repite la contraseña</Label><Input id="repeat-password" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} /></div>
          <p className="text-xs text-muted-foreground">Mínimo 8 caracteres, con letras y números.</p>
          {(error || (password && problem)) && <p role="alert" className="text-sm text-destructive">{error || problem}</p>}
          <Button type="submit" className="w-full" disabled={busy || !!problem}>{busy ? "Guardando…" : "Guardar contraseña"}</Button>
        </form>}
      </div>
    </div>
  );
}
