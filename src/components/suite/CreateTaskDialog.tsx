import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useSuite } from '@/lib/suite/store';
import { canOperateTask } from '@/lib/suite/staff-access';
import type { Dept, Priority } from '@/lib/suite/data';
import { ROLES } from '@/lib/suite/data';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';

const departments: Record<Dept, string> = { housekeeping: 'Housekeeping', mantenimiento: 'Mantenimiento', recepcion: 'Recepción', revenue: 'Revenue' };
export function CreateTaskDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { s, actions, isDemo, cloudHotelId, actorId, todayYmd } = useSuite();
  const [dept, setDept] = useState<Dept>(s.role === 'housekeeping' ? 'housekeeping' : s.role === 'maintenance' ? 'mantenimiento' : 'recepcion');
  const [person, setPerson] = useState('none');
  const [room, setRoom] = useState('');
  const [priority, setPriority] = useState<Priority>('media');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const roster = useQuery({ queryKey: ['task-assignees', cloudHotelId, actorId], enabled: open && !isDemo && !!cloudHotelId,
    queryFn: async () => {
      const { data, error } = await supabase.from('hotel_members').select('user_id,full_name,email,role,modules').eq('hotel_id', cloudHotelId!).eq('active', true).order('user_id');
      if (error) throw new Error('No se pudo leer el equipo del hotel.');
      return (data ?? []).map(m => ({ id: m.user_id, name: m.full_name || m.email, role: m.role, modules: m.modules }));
    },
  });
  const people = isDemo ? Object.entries(ROLES).map(([role, value]) => ({ id: role, name: value.person, role, modules: null })) : roster.data ?? [];
  const available = people.filter(p => canOperateTask(p.role, dept) && (!p.modules || p.modules.includes('tareas')) && (isDemo || ['owner','director','reception'].includes(s.role) || p.id === actorId));
  return <Dialog open={open} onOpenChange={o => { if (!busy) onOpenChange(o); }}><DialogContent>
    <DialogHeader><DialogTitle>Nueva tarea</DialogTitle><DialogDescription>Tarea libre del hotel, independiente de una limpieza o avería. La habitación no cambia de estado.</DialogDescription></DialogHeader>
    <form className="grid gap-3" onSubmit={async e => {
      e.preventDefault(); setError(''); setBusy(true);
      const f = new FormData(e.currentTarget); const assignee = available.find(p => p.id === person);
      try {
        const ok = await actions.createTask({ title: String(f.get('title') ?? ''), room, dept, priority, taskDate: String(f.get('date') ?? ''), deadline: String(f.get('deadline') ?? ''), comments: String(f.get('comments') ?? ''), assignee: assignee?.name ?? '', ...(!isDemo && assignee ? { assigneeId: assignee.id } : {}) });
        if (ok) { onOpenChange(false); setPerson('none'); } else setError('No se guardó la tarea. Comprueba los campos y permisos antes de reintentar.');
      } catch { setError('No se guardó la tarea. Vuelve a intentarlo.'); } finally { setBusy(false); }
    }}>
      <Label htmlFor="task-title">Descripción</Label><Input id="task-title" name="title" required maxLength={200} disabled={busy} />
      <Label htmlFor="task-dept">Departamento</Label><Select value={dept} onValueChange={v => { setDept(v as Dept); setPerson('none'); }} disabled={busy}><SelectTrigger id="task-dept"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(departments).filter(([d]) => canOperateTask(s.role, d)).map(([d, label]) => <SelectItem key={d} value={d}>{label}</SelectItem>)}</SelectContent></Select>
      <Label htmlFor="task-room">Habitación</Label><Select value={room} onValueChange={setRoom} disabled={busy}><SelectTrigger id="task-room"><SelectValue placeholder="Seleccionar habitación" /></SelectTrigger><SelectContent>{s.rooms.map(r => <SelectItem key={r.number} value={r.number}>{r.number}</SelectItem>)}</SelectContent></Select>
      <Label htmlFor="task-person">Responsable</Label><Select value={person} onValueChange={setPerson} disabled={busy || roster.isFetching}><SelectTrigger id="task-person"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">Sin asignar</SelectItem>{available.map(p => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
      {roster.isError && <p role="alert" className="text-sm text-destructive">No se pudo leer el equipo. <Button type="button" variant="link" onClick={() => void roster.refetch()}>Reintentar</Button></p>}
      <Label htmlFor="task-priority">Prioridad</Label><Select value={priority} onValueChange={v => setPriority(v as Priority)} disabled={busy}><SelectTrigger id="task-priority"><SelectValue /></SelectTrigger><SelectContent>{(['baja','media','alta'] as const).map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select>
      <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="task-date">Fecha</Label><Input id="task-date" name="date" type="date" defaultValue={todayYmd} required disabled={busy} /></div><div><Label htmlFor="task-deadline">Hora límite</Label><Input id="task-deadline" name="deadline" type="time" defaultValue="14:00" required disabled={busy} /></div></div>
      <Label htmlFor="task-comments">Notas</Label><Textarea id="task-comments" name="comments" disabled={busy} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {busy && <p role="status">Guardando tarea… espera la confirmación.</p>}
      <Button type="submit" disabled={busy || !room}>Crear tarea</Button>
    </form>
  </DialogContent></Dialog>;
}
