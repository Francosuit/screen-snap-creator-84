import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import type { Room } from './data';
import { loadOperations } from './operations';
import { quoteTariff, tariffPlanSchema, type StoredTariffPlan } from './tariffs';
// Narrow forward-compatible boundary: isolated SQL is deliberately not applied to Cloud.
const db: SupabaseClient = supabase;
export async function loadTariffPlans(hotelId: string): Promise<StoredTariffPlan[]> {
  const plans: StoredTariffPlan[] = []; let cursor = '';
  for (;;) {
    let q = db.from('hotel_tariff_plans').select('id,data,version').eq('hotel_id',hotelId).order('id').limit(100);
    if (cursor) q = q.gt('id',cursor);
    const { data,error } = await q;
    if (error) throw new Error('No se pudieron cargar las tarifas. P0.7 requiere su esquema autorizado.');
    if (!data.length) return plans;
    plans.push(...data.map(r => ({ plan:tariffPlanSchema.parse(r['data']),version:Number(r['version']) })));
    cursor = String(data.at(-1)?.['id']);
  }
}
export async function saveTariffPlan(hotelId: string, stored: StoredTariffPlan): Promise<StoredTariffPlan> {
  const plan=tariffPlanSchema.parse(stored.plan);
  const { data,error } = await db.rpc('suite_save_tariff',{_hotel:hotelId,_id:plan.id,_expected:stored.version,_data:plan});
  if(error) throw new Error(error.code==='40001' ? 'Otra persona cambió el plan. Recarga las tarifas antes de reintentar.' : 'No se guardaron las tarifas. Revisa permisos y conexión.');
  return {plan:tariffPlanSchema.parse(data['plan']),version:Number(data['version'])};
}
export async function quoteStoredTariff(hotelId:string,planId:string,number:string,from:string,to:string,pax:number) {
  const [{data:stored,error:planError},{data:row,error:roomError},ops] = await Promise.all([
    db.from('hotel_tariff_plans').select('data,version').eq('hotel_id',hotelId).eq('id',planId).maybeSingle(),
    db.from('hotel_rooms').select('number,type,rate,capacity').eq('hotel_id',hotelId).eq('number',number).eq('archived',false).maybeSingle(),
    loadOperations(hotelId),
  ]);
  if(planError || roomError || !stored || !row) throw new Error('No se pudo consultar el plan y la habitación vigentes.');
  const plan=tariffPlanSchema.parse(stored['data']);
  const room={...row,rate:Number(row['rate']),...ops.room_operations.find(r=>r.number===number)} as Room;
  return {version:Number(stored['version']),quote:quoteTariff({plan,room,reservations:ops.reservations,from,to,pax})};
}
