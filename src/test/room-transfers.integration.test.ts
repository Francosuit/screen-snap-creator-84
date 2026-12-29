import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
const connection = process.env['P06_TEST_DATABASE_URL'];
if (connection) {
  const u = new URL(connection);
  if (!['localhost','127.0.0.1','[::1]'].includes(u.hostname) || u.pathname !== '/suite_p06_test') throw new Error('P0.6 requires disposable local suite_p06_test');
}
const suite = connection ? describe : describe.skip;
const client = () => postgres(connection!, { max: 1, onnotice: () => {} });
type Sql = postgres.TransactionSql;
const O='00000000-0000-4000-a600-000000000001', R='00000000-0000-4000-a600-000000000002', X='00000000-0000-4000-a600-000000000099';
const mail=(id:string)=>`${id}@example.invalid`;
const delta=(entity:string,id:string,before:object|null,after:object|null)=>({entity,id,before,after});
async function identity(s:Sql,id:string) { await s`reset role`; await s`select set_config('request.jwt.claim.sub',${id},true),set_config('request.jwt.claims',${JSON.stringify({sub:id,email:mail(id)})},true)`; await s`set local role authenticated`; }
async function seed(s:Sql) {
  await s`reset role`; await s`select set_config('request.jwt.claim.sub','',true)`;
  const [h]=await s`insert into public.hotels(org_owner,key,name,timezone) values (${O},gen_random_uuid()::text,'P06 disposable','Europe/Madrid') returning id`;
  const hotel=String(h?.['id']);
  await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate,capacity) values (${hotel},'101',1,'Doble',100,2),(${hotel},'102',1,'Doble',150,2),(${hotel},'103',1,'Doble',100,2)`;
  await s`insert into public.hotel_members(hotel_id,user_id,role,email) values (${hotel},${R},'reception',${mail(R)})`;
  await s`insert into public.hotel_guests(hotel_id,id,data) values (${hotel},'G','{"id":"G","name":"Synthetic"}')`;
  const [d]=await s`select (now() at time zone 'Europe/Madrid')::date-date '2026-11-10' as day`;
  const day=Number(d?.['day']);
  const a={id:'A',guestId:'G',room:'101',inDay:day-2,outDay:day+3,createdDay:day-3,pax:2,amount:500,status:'confirmed',stay:'inhouse',channel:'Recepción',notes:''};
  await s`insert into public.hotel_reservations(hotel_id,id,data) values (${hotel},'A',${s.json(a)})`;
  return {hotel,day,a};
}
function moved(a:ReturnType<typeof Object.assign>,day:number,userId=R) {
  return {...a,room:'102',transfers:[{id:'move-A',fromRoom:'101',toRoom:'102',day,at:new Date().toISOString(),reason:'Ruido',userId,actor:'Recepción sintética'}]};
}
function changes(a:Record<string,unknown>,after:Record<string,unknown>,day:number) {
  const origin=String(a['room']);
  return [delta('reservations',String(a['id']),a,after),delta('room_operations',origin,{number:origin,hk:'clean',oos:false},{number:origin,hk:'dirty',oos:false}),delta('tasks',`T-${a['id']}`,null,{id:`T-${a['id']}`,room:origin,title:'Limpieza tras traslado',dept:'housekeeping',kind:'limpieza',status:'pendiente',assignee:'',priority:'media',day})];
}
async function apply(s:Sql,hotel:string,rows:object[]) { await s`select public.suite_apply_operations(${hotel}::uuid,${s.json(rows as never)})`; await s`set constraints transfer_effects immediate`; await s`set constraints transfer_effects deferred`; }
async function fixture(run:(s:Sql,f:Awaited<ReturnType<typeof seed>>)=>Promise<void>) {
  const db=client();
  try { await db.begin(async tr=>{const s=tr as unknown as Sql;const f=await seed(s);await identity(s,R);await run(s,f);throw new Error('P06_ROLLBACK');}); }
  catch(e) {if (!(e instanceof Error) || e.message!=='P06_ROLLBACK') throw e;}
  finally {await db.end();}
}
async function rejected(s:Sql,run:(sp:Sql)=>Promise<void>) {
  try {await s.savepoint(sp=>run(sp as unknown as Sql));return 'allowed';} catch(e) {return (e as {code:string}).code;}
}
suite('P06 transfer commit, RLS and concurrency in PostgreSQL',()=>{
  beforeAll(async()=>{const db=client();try {
    const platform=/const platform = `([\s\S]*?)`;/.exec(readFileSync('src/test/launch-flow.integration.test.ts','utf8'))?.[1];if(!platform)throw new Error('Missing platform');
    await db.unsafe(platform);
    for(const f of readdirSync('drizzle/migrations').filter(f=>f.endsWith('.sql')).sort()) await db.unsafe(readFileSync(`drizzle/migrations/${f}`,'utf8').replaceAll('--> statement-breakpoint',''));
    for(const f of ['0024_operations_permissions','0025_p04_security','0025_p04_limits','0026_p06_transfers']) await db.unsafe(readFileSync(`docs/${f}.draft.sql`,'utf8'));
    await db`insert into auth.users(id,email) values (${O},${mail(O)}),(${R},${mail(R)})`;
  } finally {await db.end();}},60000);
  it('commits a move where destination was used before today and retains original nights',()=>fixture(async(s,{hotel,day,a})=>{
    await s`reset role`; await s`select set_config('request.jwt.claim.sub','',true)`;
    await s`insert into public.hotel_reservations(hotel_id,id,data) values (${hotel},'PAST',${s.json({...a,id:'PAST',room:'102',inDay:day-5,outDay:day,stay:'none'})})`;
    await identity(s,R); const after=moved(a,day);await apply(s,hotel,changes(a,after,day));
    const [row]=await s`select data from public.hotel_reservations where hotel_id=${hotel} and id='A'`;
    expect(row?.['data']).toEqual(after);
    const intervals=await s`select * from public.suite_room_intervals(${s.json(after)})`;
    expect(intervals).toEqual([{room:'101',from_day:day-2,to_day:day},{room:'102',from_day:day,to_day:day+3}]);
    expect((await s`select * from public.hotel_tasks where hotel_id=${hotel}`).length).toBe(1);
  }));
  it('rejects a move without history',()=>fixture(async(s,{hotel,a})=>{expect(await rejected(s,sp=>apply(sp,hotel,[delta('reservations','A',a,{...a,room:'102'})]))).toBe('23514');}));
  it('rejects a forged responsible identity',()=>fixture(async(s,{hotel,day,a})=>{expect(await rejected(s,sp=>apply(sp,hotel,changes(a,moved(a,day,X),day)))).toBe('42501');}));
  it('rejects missing reason or historical/future transfer day',()=>fixture(async(s,{hotel,day,a})=>{
    for(const bad of [moved(a,day-1),moved(a,day+1),{...moved(a,day),transfers:[{...moved(a,day).transfers[0],reason:''}]}]) expect(await rejected(s,sp=>apply(sp,hotel,changes(a,bad,day)))).toBe('23514');
  }));
  it('requires origin cleaning in the same atomic batch and rolls back the booking',()=>fixture(async(s,{hotel,day,a})=>{
    expect(await rejected(s,sp=>apply(sp,hotel,[delta('reservations','A',a,moved(a,day))]))).toBe('23514');
    expect((await s`select data from public.hotel_reservations where hotel_id=${hotel} and id='A'`)[0]?.['data']).toEqual(a);
  }));
  it('rejects OOS, unclean destination and capacity overflow at commit',()=>fixture(async(s,{hotel,day,a})=>{
    await s`reset role`; await s`select set_config('request.jwt.claim.sub','',true)`;await s`update public.hotel_room_operations set data=jsonb_set(data,'{oos}','true') where hotel_id=${hotel} and id='102'`;await identity(s,R);
    expect(await rejected(s,sp=>apply(sp,hotel,changes(a,moved(a,day),day)))).toBe('23P01');
    await s`reset role`;await s`select set_config('request.jwt.claim.sub','',true)`;await s`update public.hotel_room_operations set data='{"number":"102","hk":"dirty","oos":false}' where hotel_id=${hotel} and id='102'`;await identity(s,R);
    expect(await rejected(s,sp=>apply(sp,hotel,changes(a,moved(a,day),day)))).toBe('23P01');
    await s`reset role`;await s`select set_config('request.jwt.claim.sub','',true)`;await s`update public.hotel_room_operations set data='{"number":"102","hk":"clean","oos":false}' where hotel_id=${hotel} and id='102'`;await identity(s,R);
    expect(await rejected(s,sp=>apply(sp,hotel,changes(a,{...moved(a,day),pax:3},day)))).toBe('23514');
  }));
  it('rejects repeat/stale batches without creating another transfer or cleaning',()=>fixture(async(s,{hotel,day,a})=>{
    const batch=changes(a,moved(a,day),day);await apply(s,hotel,batch);
    expect(await rejected(s,sp=>apply(sp,hotel,batch))).toBe('40001');
    expect((await s`select * from public.hotel_tasks where hotel_id=${hotel}`).length).toBe(1);
  }));
  it('prevents editing or deleting prior transfer history',()=>fixture(async(s,{hotel,day,a})=>{
    const after=moved(a,day);await apply(s,hotel,changes(a,after,day));
    for(const bad of [{...after,transfers:[]},{...after,transfers:[{...after.transfers[0],reason:'Rewrite'}]}]) expect(await rejected(s,sp=>apply(sp,hotel,[delta('reservations','A',after,bad)]))).toBe('23514');
    // Reception cannot delete any booking under existing RLS; owner exercises the new history guard.
    expect(await rejected(s,sp=>apply(sp,hotel,[delta('reservations','A',after,null)]))).toBe('42501');
    await identity(s,O);
    expect(await rejected(s,sp=>apply(sp,hotel,[delta('reservations','A',after,null)]))).toBe('23514');
  }));
  it('staff occupancy projection preserves segments but excludes transfer motives and identities',()=>fixture(async(s,{hotel,day,a})=>{
    await apply(s,hotel,changes(a,moved(a,day),day));
    await s`reset role`;await s`select set_config('request.jwt.claim.sub','',true)`;
    await s`insert into public.hotel_members(hotel_id,user_id,role,email) values (${hotel},${X},'housekeeping',${mail(X)})`;
    await identity(s,X);const [row]=await s`select public.suite_load_operations(${hotel}::uuid) as data`;
    const reservation=row?.['data'].reservations[0];expect(reservation.transfers).toEqual([{fromRoom:'101',toRoom:'102',day}]);
    expect(JSON.stringify(reservation)).not.toContain('Ruido');expect(JSON.stringify(reservation)).not.toContain(R);expect(reservation.amount).toBeUndefined();
  }));
  it('exact local rollback retains all stored history and restores prior functions',()=>fixture(async(s,{hotel,day,a})=>{
    await apply(s,hotel,changes(a,moved(a,day),day));
    const before=(await s`select data from public.hotel_reservations where hotel_id=${hotel} and id='A'`)[0]?.['data'];
    await s`reset role`;await s`select set_config('request.jwt.claim.sub','',true)`;
    await s.unsafe(readFileSync('docs/0026_p06_transfers.rollback.sql','utf8'));
    expect((await s`select data from public.hotel_reservations where hotel_id=${hotel} and id='A'`)[0]?.['data']).toEqual(before);
    const [fn]=await s`select pg_get_functiondef('public.suite_operational_guard()'::regprocedure) as definition`;
    expect(fn?.['definition']).not.toContain('suite_room_intervals');
  }));
  it('rejects another organization before any operational write',()=>fixture(async(s,{hotel,day,a})=>{await identity(s,X);expect(await rejected(s,sp=>apply(sp,hotel,changes(a,moved(a,day,X),day)))).toBe('42501');}));
  it('serializes two concurrent moves to one destination: exactly one wins',async()=>{
    const db=client(),other=client();let f:Awaited<ReturnType<typeof seed>>|undefined;
    try {
      f=await db.begin(tr=>seed(tr as unknown as Sql));const {hotel,day,a}=f;
      const b={...a,id:'B',room:'103'};await db`insert into public.hotel_reservations(hotel_id,id,data) values (${hotel},'B',${db.json(b)})`;
      const run=(c:ReturnType<typeof client>,before:Record<string,unknown>)=>c.begin(async tr=>{const s=tr as unknown as Sql;await identity(s,R);const after={...before,room:'102',transfers:[{...moved(a,day).transfers[0],id:`move-${before['id']}`,fromRoom:String(before['room'])}]};await apply(s,hotel,changes(before,after,day));});
      const results=await Promise.allSettled([run(db,a),run(other,b)]);
      expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
      expect((results.find(x=>x.status==='rejected') as PromiseRejectedResult).reason.code).toBe('23P01');
      expect((await db`select * from public.hotel_reservations where hotel_id=${hotel} and data->>'room'='102'`).length).toBe(1);
      expect((await db`select * from public.hotel_tasks where hotel_id=${hotel}`).length).toBe(1);
    } finally {await db.end();await other.end();}
  });
});
