import { Component, Suspense } from 'react';
import type { ReactNode } from 'react';
import { QueryErrorResetBoundary, queryOptions, useSuspenseQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Pill } from './ui';
import { inspectChannelManager } from '@/lib/suite/api/connection.functions';
import { CHANNEL_STATE_LABELS } from '@/lib/suite/api/distribution';
import type { ChannelState } from '@/lib/suite/api/distribution';
import { InboundPanel } from './InboundPanel';
import { ApiManager } from './ApiManager';

const stateStyle: Record<ChannelState, string> = {
  not_connected: 'bg-muted text-muted-foreground', pending_authorization: 'bg-st-dirty/15', incomplete: 'bg-st-dirty/15',
  connected: 'bg-st-ready/15 text-st-ready', syncing: 'bg-st-ready/15 text-st-ready', error: 'bg-st-maint/10 text-st-maint',
};
const nextStep: Record<ChannelState, string> = {
  not_connected: 'Requiere acceso oficial de socio de conectividad antes de poder conectarse.',
  pending_authorization: 'Acceso solicitado. A la espera de la autorización del canal.',
  incomplete: 'Faltan correspondencias de habitaciones o tarifas, o la prueba real con el canal.',
  connected: 'Conexión comprobada con el canal.', syncing: 'Enviando o recibiendo cambios.',
  error: 'La última sincronización falló. Las operaciones del hotel y los demás canales no se ven afectados.',
};

class ConnectionErrorBoundary extends Component<{ children: ReactNode; reset: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div role="alert" className="border-y py-6"><p className="text-sm">No se pudo comprobar el estado de los canales. Verifica tu sesión y los permisos de propietario o dirección.</p><Button className="mt-3" variant="outline" onClick={() => { this.props.reset(); this.setState({ failed: false }); }}><RefreshCw className="size-4" />Reintentar</Button></div>;
  }
}

export function IntegrationConsole({ hotelId, identity }: { hotelId: string; identity: string }) {
  return <QueryErrorResetBoundary>{({ reset }) => <ConnectionErrorBoundary key={`${hotelId}:${identity}`} reset={reset}><Suspense fallback={<div role="status" className="flex items-center gap-2 border-y py-8 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />Comprobando canales del hotel…</div>}><HotelConsole hotelId={hotelId} identity={identity} /></Suspense></ConnectionErrorBoundary>}</QueryErrorResetBoundary>;
}

function HotelConsole({ hotelId, identity }: { hotelId: string; identity: string }) {
  const inspect = useServerFn(inspectChannelManager);
  const { data: status, refetch, isFetching } = useSuspenseQuery(queryOptions({ queryKey: ['hotel-channel-manager', hotelId, identity], queryFn: () => inspect({ data: { hotelId } }), staleTime: 0, retry: false, refetchOnWindowFocus: false }));
  return <section className="border-y py-5">
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
      <div className="min-w-0"><h2 className="text-lg font-semibold">Channel Manager Suite OS</h2><p className="mt-1 text-sm text-muted-foreground">Conexión directa e independiente con cada canal · PMS central: Suite Hotel OS</p><p className="mt-1 break-words text-sm">{status.hotelName}</p></div>
      <Button variant="outline" size="icon" disabled={isFetching} aria-label="Actualizar estado de canales" title="Actualizar estado de canales" onClick={() => { void refetch(); }}><RefreshCw className={`size-4 ${isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} /></Button>
    </div>
    <ul className="mt-5 divide-y border-y">
      {status.channels.map(c => <li key={c.channel} className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
        <div className="min-w-0"><p className="font-semibold">{c.name}</p><Pill className={`mt-1 ${stateStyle[c.state]}`}>{CHANNEL_STATE_LABELS[c.state].toUpperCase()}</Pill></div>
        <div className="min-w-0 text-sm">
          <p>{nextStep[c.state]}</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-4">
            <div><dt>Habitaciones</dt><dd className="text-foreground">{c.roomsMapped ? `${c.roomsMapped} asociadas` : 'Sin asociar'}</dd></div>
            <div><dt>Tarifas</dt><dd className="text-foreground">{c.ratesMapped ? `${c.ratesMapped} asociadas` : 'Sin asociar'}</dd></div>
            <div><dt>Disponibilidad</dt><dd className="text-foreground">{c.capabilities.includes('availability') ? 'Activa' : 'No activada'}</dd></div>
            <div><dt>Última sincronización</dt><dd className="text-foreground">{c.lastSyncAt ? new Date(c.lastSyncAt).toLocaleString('es', { timeZone: status.hotelTimezone }) : 'Nunca'}</dd></div>
          </dl>
          {c.lastError && <p role="alert" className="mt-2 text-xs text-st-maint">{c.lastError}</p>}
        </div>
      </li>)}
    </ul>
    <p className="mt-3 text-xs text-muted-foreground">Ningún canal está conectado. Un canal solo aparece como conectado después de superar una prueba real. Próximamente otros canales.</p>
    <ApiManager hotelId={hotelId} identity={identity} />
    <InboundPanel hotelId={hotelId} identity={identity} timezone={status.hotelTimezone} />
  </section>;
}
