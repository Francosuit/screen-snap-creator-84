import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, SectionTitle } from './ui';
import { useSuite, eur } from '@/lib/suite/store';
import { offsetToYmd } from '@/lib/suite/clock';
import { loadTariffPlans, saveTariffPlan, quoteStoredTariff } from '@/lib/suite/tariff-cloud';
import { tariffPlanSchema, TARIFF_ERRORS, type StoredTariffPlan, type TariffPlan, type TariffRule } from '@/lib/suite/tariffs';

function Conditions({value,onChange,prefix}:{value:TariffPlan|TariffRule;onChange:(patch:Partial<TariffRule>)=>void;prefix:string}) {
  return <div className="grid gap-3 sm:grid-cols-3">
    <label className="text-sm">Precio por noche (€)<Input aria-label={`${prefix} precio`} type="number" min="0" step="0.01" value={value.priceCents===null?'':value.priceCents/100} onChange={e=>onChange({priceCents:e.target.value===''?null:Math.round(Number(e.target.value)*100)})}/></label>
    {(['minNights','maxNights'] as const).map((k,i)=><label key={k} className="text-sm">{i?'Máximo de noches':'Mínimo de noches'}<Input aria-label={`${prefix} ${i?'máximo':'mínimo'}`} type="number" min="1" max="366" value={value[k]??''} onChange={e=>onChange({[k]:e.target.value===''?null:Number(e.target.value)})}/></label>)}
    {(['closed','closedArrival','closedDeparture'] as const).map((k,i)=><label key={k} className="flex items-center gap-2 text-sm"><input aria-label={`${prefix} ${['venta cerrada','entrada cerrada','salida cerrada'][i]}`} type="checkbox" checked={value[k]} onChange={e=>onChange({[k]:e.target.checked})}/>{['Cerrar venta','Cerrar entrada','Cerrar salida'][i]}</label>)}
  </div>;
}
export function TariffBoard() {
  const {cloudHotelId,actorId,isDemo,s,today}=useSuite();
  if(isDemo) return <Card className="mt-6"><SectionTitle>Tarifas y temporadas</SectionTitle><p className="text-sm text-muted-foreground">Gestión de tarifas disponible en hoteles con cuenta. No se modifican los datos de demostración.</p></Card>;
  if(!cloudHotelId || !actorId) return null;
  return <HotelTariffs key={`${actorId}:${cloudHotelId}`} hotelId={cloudHotelId} actorId={actorId} rooms={s.rooms} role={s.role} day={today}/>;
}
function HotelTariffs({hotelId,actorId,rooms,role,day}:{hotelId:string;actorId:string;rooms:ReturnType<typeof useSuite>['s']['rooms'];role:string;day:number}) {
  const cache=useQueryClient();const key=['tariff-plans',actorId,hotelId];
  const query=useQuery({queryKey:key,queryFn:()=>loadTariffPlans(hotelId),retry:false});
  const [draft,setDraft]=useState<StoredTariffPlan|null>(null);const [error,setError]=useState('');
  const [planId,setPlanId]=useState('');const [number,setNumber]=useState('');const [from,setFrom]=useState(offsetToYmd(day));const [to,setTo]=useState(offsetToYmd(day+1));const [pax,setPax]=useState(1);
  const canEdit=['owner','director','revenue'].includes(role);
  const save=useMutation({mutationFn:(d:StoredTariffPlan)=>saveTariffPlan(hotelId,d),onSuccess:async d=>{setDraft(d);setError('');await cache.invalidateQueries({queryKey:key});},onError:e=>setError(e.message)});
  const quote=useMutation({mutationFn:()=>quoteStoredTariff(hotelId,planId,number,from,to,pax)});
  const change=(p:Partial<TariffPlan>)=>{if(draft)setDraft({...draft,plan:{...draft.plan,...p}});save.reset();};
  const season=(id:string,p:Partial<TariffRule>)=>change({rules:draft!.plan.rules.map(r=>r.id===id?{...r,...p}:r)});
  const selectClass='w-full rounded-md border bg-background p-2 text-sm';
  return <Card className="mt-6"><SectionTitle>Tarifas y temporadas</SectionTitle>
    <p className="mb-4 text-sm text-muted-foreground">Una cotización no bloquea habitaciones. La disponibilidad se consulta al calcular; las reservas confirmadas conservan su importe.</p>
    {query.isPending?<p>Cargando tarifas…</p>:query.error?<div role="alert"><p>{query.error.message}</p><Button variant="outline" onClick={()=>query.refetch()}>Reintentar tarifas</Button></div>:<>
      <div className="mb-4 flex flex-wrap gap-2">{query.data?.map(d=><Button key={d.plan.id} variant="outline" onClick={()=>{setDraft(structuredClone(d));setError('');save.reset();}}>{d.plan.name}</Button>)}
      {canEdit&&<Button onClick={()=>{setDraft({version:0,plan:tariffPlanSchema.parse({id:crypto.randomUUID(),name:'Nuevo plan',active:true,currency:'EUR',priceCents:null,minNights:null,maxNights:null,closed:false,cancellationTerms:null,rules:[]})});}}>Nuevo plan tarifario</Button>}</div>
      {!query.data?.length&&<p className="text-sm text-muted-foreground">No hay planes configurados.</p>}
      {draft&&<form className="space-y-4 rounded-xl border p-4" onSubmit={e=>{e.preventDefault();const parsed=tariffPlanSchema.safeParse(draft.plan);if(!parsed.success){setError(parsed.error.issues.map(i=>i.message).join(' · '));return;}save.mutate({...draft,plan:parsed.data});}}>
        <fieldset disabled={!canEdit||save.isPending} className="space-y-4">
          <label className="block text-sm">Nombre del plan<Input aria-label="Nombre del plan" value={draft.plan.name} onChange={e=>change({name:e.target.value})}/></label>
          <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.plan.active} onChange={e=>change({active:e.target.checked})}/>Plan activo</label>
          <div className="grid gap-3 sm:grid-cols-2">{(['validFrom','validTo'] as const).map((k,i)=><label key={k} className="text-sm">{i?'Vigente hasta (salida inclusive)':'Vigente desde'}<Input aria-label={i?'Vigencia hasta':'Vigencia desde'} type="date" value={draft.plan[k]??''} onChange={e=>change({[k]:e.target.value||null})}/></label>)}</div>
          <Conditions value={draft.plan} onChange={change} prefix="Plan"/>
          <p className="text-xs text-muted-foreground">Precio vacío: usar la tarifa base de cada habitación. Restricciones vacías: sin límite adicional.</p>
          <label className="block text-sm">Condiciones de cancelación<Input aria-label="Condiciones de cancelación" value={draft.plan.cancellationTerms??''} onChange={e=>change({cancellationTerms:e.target.value||null})}/></label>
          <h3 className="font-semibold">Temporadas y restricciones por período</h3>
          <p className="text-xs text-muted-foreground">Fin de temporada excluido. Precio: habitación → categoría → hotel → plan → base. Mayor prioridad gana dentro del mismo destino; restricciones se acumulan.</p>
          {draft.plan.rules.map((r,i)=><section key={r.id} aria-label={`Temporada ${i+1}`} className="space-y-3 rounded-lg border p-3">
            <div className="grid gap-3 sm:grid-cols-2"><label>Desde<Input aria-label={`Temporada ${i+1} desde`} type="date" value={r.from} onChange={e=>season(r.id,{from:e.target.value})}/></label><label>Hasta<Input aria-label={`Temporada ${i+1} hasta`} type="date" value={r.to} onChange={e=>season(r.id,{to:e.target.value})}/></label></div>
            <div className="grid gap-3 sm:grid-cols-3"><label>Aplicar a<select aria-label={`Temporada ${i+1} ámbito`} className={selectClass} value={r.scope} onChange={e=>season(r.id,{scope:e.target.value as TariffRule['scope'],target:''})}><option value="hotel">Hotel</option><option value="type">Categoría</option><option value="room">Habitación</option></select></label>
            {r.scope!=='hotel'&&<label>Destino<select aria-label={`Temporada ${i+1} destino`} className={selectClass} value={r.target} onChange={e=>season(r.id,{target:e.target.value})}><option value="">Seleccionar</option>{[...new Set(rooms.map(x=>r.scope==='room'?x.number:x.type))].map(x=><option key={x}>{x}</option>)}</select></label>}
            <label>Prioridad<Input aria-label={`Temporada ${i+1} prioridad`} type="number" min="0" max="1000" value={r.priority} onChange={e=>season(r.id,{priority:Number(e.target.value)})}/></label></div>
            <Conditions value={r} onChange={p=>season(r.id,p)} prefix={`Temporada ${i+1}`}/><Button type="button" variant="outline" onClick={()=>change({rules:draft.plan.rules.filter(x=>x.id!==r.id)})}>Quitar temporada {i+1}</Button>
          </section>)}
          <Button type="button" variant="outline" disabled={draft.plan.rules.length>=50} onClick={()=>change({rules:[...draft.plan.rules,{id:crypto.randomUUID(),from,to,scope:'hotel',target:'',priority:0,priceCents:null,minNights:null,maxNights:null,closed:false,closedArrival:false,closedDeparture:false}]})}>Añadir temporada</Button>
          {canEdit&&<Button type="submit" className="ml-2">{save.isPending?'Guardando tarifas…':'Guardar tarifas'}</Button>}
        </fieldset>
        {error&&<p role="alert" className="text-destructive">{error}</p>}{save.isSuccess&&<p role="status">Tarifas guardadas · versión {draft.version}</p>}
      </form>}
      <form className="mt-5 space-y-3 border-t pt-4" onSubmit={e=>{e.preventDefault();quote.mutate();}} onChange={()=>quote.reset()}>
        <h3 className="font-semibold">Consultar cotización</h3><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label>Plan<select aria-label="Plan de cotización" className={selectClass} value={planId} onChange={e=>setPlanId(e.target.value)} required><option value="">Seleccionar</option>{query.data?.map(d=><option key={d.plan.id} value={d.plan.id}>{d.plan.name}</option>)}</select></label>
          <label>Habitación<select aria-label="Habitación de cotización" className={selectClass} value={number} onChange={e=>setNumber(e.target.value)} required><option value="">Seleccionar</option>{rooms.map(r=><option key={r.number}>{r.number}</option>)}</select></label>
          <label>Entrada<Input aria-label="Entrada de cotización" type="date" required value={from} onChange={e=>setFrom(e.target.value)}/></label><label>Salida<Input aria-label="Salida de cotización" type="date" required value={to} onChange={e=>setTo(e.target.value)}/></label><label>Huéspedes<Input aria-label="Huéspedes de cotización" type="number" min="1" required value={pax} onChange={e=>setPax(Number(e.target.value))}/></label>
        </div><Button disabled={quote.isPending}>{quote.isPending?'Consultando…':'Calcular cotización'}</Button>
        {quote.error&&<p role="alert">{quote.error.message}</p>}{quote.data&&<div role="status">{quote.data.quote.ok?<><p className="font-semibold">Total: {eur(quote.data.quote.totalCents/100)} · versión {quote.data.version}</p>{quote.data.quote.nights.map(n=><p key={n.date} className="text-sm">{n.date}: {eur(n.amountCents/100)}</p>)}</>:<p>{TARIFF_ERRORS[quote.data.quote.reason]}</p>}</div>}
      </form>
    </>}
  </Card>;
}
