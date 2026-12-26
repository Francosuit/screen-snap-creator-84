import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cleaningHistory, type CleaningEvent } from '@/lib/suite/cloud';
import { useSuite } from '@/lib/suite/store';

const labels: Record<string, string> = {
  cleaning_created: 'Limpieza creada', cleaning_start: 'Limpieza iniciada',
  cleaning_finish: 'Limpieza finalizada', cleaning_approve: 'Limpieza aprobada',
  cleaning_return: 'Limpieza devuelta', cleaning_update: 'Limpieza actualizada',
};
export function CleaningHistory({ room }: { room: string }) {
  const { cloudHotelId, isDemo, cloud, timeZone } = useSuite();
  const [events, setEvents] = useState<CleaningEvent[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setEvents([]); setError('');
    if (isDemo || !cloudHotelId) return;
    setLoading(true);
    cleaningHistory(cloudHotelId, room).then(rows => { if (active) setEvents(rows); })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : 'No se pudo consultar el historial.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [cloudHotelId, room, isDemo, cloud, retry]);
  return <section aria-label="Historial de limpieza" className="space-y-2 text-xs">
    <h3 className="font-semibold">Historial de limpieza</h3>
    {isDemo ? <p className="text-muted-foreground">Demostración: el historial no se guarda en la nube.</p> : <>
      {loading && <p role="status">Consultando historial…</p>}
      {error && <div role="alert"><p>{error}</p><Button size="sm" variant="outline" onClick={() => setRetry(n => n + 1)}>Reintentar historial</Button></div>}
      {!loading && !error && !events.length && <p className="text-muted-foreground">Sin eventos de limpieza persistentes. Las operaciones anteriores no se reconstruyen.</p>}
      {events.map(e => <div key={e.id} className="rounded-md border p-2">
        <div className="font-medium">{labels[e.action] ?? 'Cambio de limpieza'} · {e.after.room}</div>
        <div>{new Date(e.at).toLocaleString('es-ES', { timeZone })}</div>
        <div>{e.before?.status ?? 'Sin ciclo'} → {e.after.status ?? '—'}</div>
        <div>Usuario: {e.actor ?? 'Servicio'}{e.action === 'cleaning_start' && e.after.cleanedBy ? ` · ${e.after.cleanedBy}` : ''}</div>
        {e.after.startedIso && <div>Inicio: {new Date(e.after.startedIso).toLocaleString('es-ES', { timeZone })}</div>}
        {e.after.endedIso && <div>Fin: {new Date(e.after.endedIso).toLocaleString('es-ES', { timeZone })}</div>}
      </div>)}
      {events.length === 50 && <p>Se muestran los últimos 50 eventos.</p>}
    </>}
  </section>;
}
