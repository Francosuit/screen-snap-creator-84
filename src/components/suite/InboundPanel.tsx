import { queryOptions, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { ArrowDownToLine, LoaderCircle } from 'lucide-react';
import { inboundStatus } from '@/lib/suite/api/inbound.functions';

const reasons: Record<string, string> = {
  property_mismatch: 'La propiedad no corresponde a este hotel', invalid_payload: 'Formato de reserva no válido', invalid_dates: 'Fechas no válidas',
  currency_unsupported: 'Moneda no admitida', multi_room_unsupported: 'Reservas de varias habitaciones aún no admitidas', room_type_unmapped: 'Tipo de habitación sin correspondencia',
  no_room_available: 'Sin habitación libre de ese tipo (sobreventa evitada)', capacity_exceeded: 'Supera la capacidad de la habitación', stay_in_progress: 'Estancia en curso: revisión manual en recepción',
  hotel_mismatch: 'Hotel u organización no coinciden', write_conflict: 'Cambio simultáneo: reintentar', request_pending: 'Solicitud pendiente: no bloquea habitación',
  unknown_booking: 'Reserva desconocida', past_stay: 'Estancia ya terminada',
};
const statusLabel: Record<string, string> = { applied: 'Guardada', duplicate: 'Duplicado ignorado', ignored: 'Ignorada', rejected: 'Rechazada' };

/** Read-only history of bookings received from sales channels. It never sends or simulates a booking. */
export function InboundPanel({ hotelId, identity, timezone }: { hotelId: string; identity: string; timezone: string }) {
  const status = useServerFn(inboundStatus);
  const { data, isLoading, isError } = useQuery(queryOptions({ queryKey: ['hotel-api-inbound', hotelId, identity], queryFn: () => status({ data: { hotelId } }), staleTime: 0, retry: false, refetchOnWindowFocus: false }));
  return <div className="mt-6 border-t pt-5">
    <h3 className="flex items-center gap-2 text-base font-semibold"><ArrowDownToLine className="size-4" />Reservas recibidas de canales</h3>
    <p className="mt-1 text-xs text-muted-foreground">Historial de sincronización del hotel. Cada reserva externa se guarda en el PMS antes de confirmarse al canal.</p>
    {isLoading ? <p role="status" className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />Leyendo historial…</p>
      : isError || !data ? <p role="alert" className="mt-3 text-sm text-st-maint">No se pudo leer el historial de sincronización.</p>
      : data.log.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Sin reservas recibidas todavía.</p>
      : <ul className="mt-2 divide-y text-sm">{data.log.map(e => <li key={`${e.source}-${e.revisionId}-${e.at}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2">
        <span className="min-w-0 break-words">{e.source} · {e.bookingCode ?? '—'} · {e.revisionType ?? '—'}{e.room ? ` · hab. ${e.room}` : ''}{e.reason ? ` · ${reasons[e.reason] ?? e.reason}` : ''}<span className="block text-xs text-muted-foreground">{new Date(e.at).toLocaleString('es', { timeZone: timezone })} · rev {e.revisionId}</span></span>
        <span className="shrink-0 text-xs">{statusLabel[e.status] ?? e.status}</span></li>)}</ul>}
  </div>;
}
