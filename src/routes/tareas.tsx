import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSuite } from "@/lib/suite/store";
import { Card, PageHeader, PrioPill, TaskPill } from "@/components/suite/ui";
import { ReportIssueDialog } from "@/components/suite/panels";
import { CreateTaskDialog } from "@/components/suite/CreateTaskDialog";
import { isCleaningTask } from "@/lib/suite/task-rules";
import { canReviewCleaning, canOperateTask } from "@/lib/suite/staff-access";
import { taskDayLabel } from "@/lib/suite/task-date";
import { CleaningTimer } from "@/components/suite/CleaningTimer";

export const Route = createFileRoute("/tareas")({
  head: () => ({
    meta: [
      { title: "Tareas — Suite Hotel OS" },
      { name: "description", content: "Tareas de housekeeping, mantenimiento y recepción con prioridad y hora límite." },
      { property: "og:title", content: "Tareas — Suite Hotel OS" },
      { property: "og:description", content: "Tareas operativas con prioridad y trazabilidad." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Tareas,
});

const DEPT = { housekeeping: "Housekeeping", mantenimiento: "Mantenimiento", recepcion: "Recepción", revenue: "Revenue" } as const;

function Tareas() {
  const { s, actions, isDemo, today, cloud, actorId, actorName } = useSuite();
  const scope = s.role === "housekeeping" ? "housekeeping" : s.role === "maintenance" ? "mantenimiento" : null;
  const [dept, setDept] = useState<string>("todas");
  const [create, setCreate] = useState(false);
  const [report, setReport] = useState(false);
  const list = s.tasks.filter((t) => (scope ? t.dept === scope : dept === "todas" || t.dept === dept));
  const review = s.rooms.filter((r) => r.hk === "inspect").map((r) => ({ room: r.number, cycle: s.tasks.find((t) => t.room === r.number && isCleaningTask(t) && t.status === "completada" && !t.approvedIso && !t.returnedIso) }));
  const fmtDur = (sec?: number) => (sec == null ? "—" : `${Math.floor(sec / 60)} min ${sec % 60} s`);
  return (
    <div>
      <PageHeader title="Tareas" sub={`${list.filter((t) => t.status !== "completada").length} abiertas · ${s.incidents.filter((i) => i.status !== "resuelta").length} incidencias activas`}
        right={<div className="flex flex-wrap gap-2">{s.role !== "revenue" && <Button onClick={() => setCreate(true)}>Nueva tarea</Button>}<Button variant="outline" onClick={() => setReport(true)}><AlertTriangle className="mr-1.5 h-4 w-4" />Reportar problema</Button></div>} />
      {cloud === "pending" && <p role="status" className="mb-3 text-sm">Guardando limpieza… espera la confirmación.</p>}
      {!scope && (
        <div className="mb-4 max-w-full overflow-x-auto">
          <Tabs value={dept} onValueChange={setDept}>
            <TabsList className="min-w-max"><TabsTrigger value="todas">Todas</TabsTrigger><TabsTrigger value="housekeeping">Housekeeping</TabsTrigger><TabsTrigger value="mantenimiento">Mantenimiento</TabsTrigger><TabsTrigger value="recepcion">Recepción</TabsTrigger></TabsList>
          </Tabs>
        </div>
      )}
      {(!scope || scope === "housekeeping") && review.length > 0 && (
        <section aria-label="Habitaciones a revisar" className="mb-4">
          <h2 className="mb-2 text-sm font-semibold">A revisar · {review.length}</h2>
          <div className="grid gap-2">
            {review.map(({ room, cycle }) => (
              <Card key={room} className="p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="grid h-10 w-12 place-items-center rounded-lg bg-muted font-semibold">{room}</div>
                  <div className="tnum min-w-0 flex-1 text-xs text-muted-foreground">
                    <div className="text-sm font-medium text-foreground">Limpieza terminada, pendiente de aprobación</div>
                    <span>{cycle?.cleanedBy || cycle?.assignee || "—"}</span> · <span>Fin {cycle?.endedAt ?? "—"}</span> · <span>Duración {fmtDur(cycle?.durationSec)}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" asChild><Link to="/hotel" search={{ room }}>Ver ficha</Link></Button>
                    {cycle && canReviewCleaning(s.role, actorName, cycle, actorId) && <Button size="sm" disabled={cloud === "pending"} variant="outline" onClick={() => { const r = window.prompt("Motivo de la devolución (opcional)"); if (r !== null) actions.roomOp(room, "return", r); }}>Devolver</Button>}
                    {cycle && canReviewCleaning(s.role, actorName, cycle, actorId) && <Button size="sm" disabled={cloud === "pending"} onClick={() => actions.roomOp(room, "approve")}>Aprobar</Button>}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}
      <div className="grid gap-3">
        {list.map((t) => (
          <Card key={t.id} className="p-4">
            <div className="grid gap-3 md:grid-cols-[64px_minmax(0,1fr)_auto] md:items-center">
              <div className="flex items-center gap-3 md:block">
                <div className="grid h-12 w-14 place-items-center rounded-xl bg-muted text-base font-semibold">{t.room}</div>
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{t.title}</span><PrioPill p={t.priority} /><TaskPill s={t.status} /></div>
                <div className="tnum mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                  <span>{t.assignee}</span><span>{DEPT[t.dept]}</span><span>{taskDayLabel(t.day, isDemo ? "demo" : "real", t.taskDate, today)} · límite {t.deadline}</span>
                  {t.nextCheckIn && <span>Próx. check-in {t.nextCheckIn}</span>}
                  {t.startedAt && <span>Inicio {t.startedAt}</span>}{t.endedAt && <span>Fin {t.endedAt}</span>}
                  {t.startedIso && <span>Tiempo <CleaningTimer startIso={t.startedIso} endIso={t.endedIso} /></span>}{t.approvedIso && <span>Aprobada · {t.approvedBy}</span>}{t.returnedIso && <span>Devuelta · {t.returnedBy}</span>}
                </div>
                {t.comments && <div className="mt-1 text-sm text-muted-foreground">{t.comments}</div>}
              </div>
              <div className="flex gap-2">
                {t.status === "pendiente" && canOperateTask(s.role, t.dept) && <Button size="sm" disabled={cloud === "pending"} onClick={() => actions.startTask(t.id)}>{isCleaningTask(t) ? "Empezar limpieza" : "Empezar"}</Button>}
                {t.status === "en_proceso" && canOperateTask(s.role, t.dept) && <Button size="sm" disabled={cloud === "pending"} onClick={() => actions.finishTask(t.id)}>{isCleaningTask(t) ? "Finalizar limpieza" : "Resuelto"}</Button>}
              </div>
            </div>
          </Card>
        ))}
      </div>
      <CreateTaskDialog key={`${s.hotel}:${s.role}`} open={create} onOpenChange={setCreate} />
      <ReportIssueDialog open={report} onOpenChange={setReport} />
    </div>
  );
}
