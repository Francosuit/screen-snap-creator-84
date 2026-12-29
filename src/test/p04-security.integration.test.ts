import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

const connection = process.env['P04_TEST_DATABASE_URL'];
if (connection) {
  const u = new URL(connection);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.pathname !== '/suite_p04_test') throw new Error('P0.4 requires disposable localhost suite_p04_test');
}
const suite = connection ? describe : describe.skip;
const client = () => { if (!connection) throw new Error('Missing isolated P0.4 URL'); return postgres(connection, { max: 1, onnotice: () => {} }); };
type Sql = postgres.TransactionSql;
const O = '00000000-0000-4000-8000-000000000001';
const D = '00000000-0000-4000-8000-000000000002';
const R = '00000000-0000-4000-8000-000000000003';
const H = '00000000-0000-4000-8000-000000000004';
const M = '00000000-0000-4000-8000-000000000005';
const V = '00000000-0000-4000-8000-000000000006';
const X = '00000000-0000-4000-8000-000000000099';
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mail = (id: string) => `${id}@example.invalid`;
const drafts = ['0024_operations_permissions', '0025_p04_security', '0025_p04_limits'];
const task = { id: 'T-p04', room: '101', title: 'Limpieza', dept: 'housekeeping', status: 'pendiente', assignee: '', priority: 'media', day: 0 };
const running = { ...task, status: 'en_proceso', startedAt: '10:00', startedIso: '2026-12-29T10:00:00Z', cleanedBy: 'Limpieza', cleanedByUserId: H };
const finished = { ...running, status: 'completada', endedAt: '10:20', endedIso: '2026-12-29T10:20:00Z', durationSec: 1200 };
const dirty = { number: '101', hk: 'dirty', oos: false };
const guest = { id: 'g-p04', name: 'Private synthetic guest', doc: 'PRIVATE-DOC', email: 'private@example.invalid', phone: 'PRIVATE-PHONE' };
const reservation = { id: 'R-p04', guestId: guest.id, room: '101', inDay: 10, outDay: 12, pax: 2, amount: 200, status: 'confirmed', stay: 'finished', notes: 'PRIVATE-NOTES', history: [{ text: 'PRIVATE-HISTORY' }], channel: 'Directa' };
const delta = (entity: string, id: string, before: object | null, after: object | null) => ({ entity, id, before, after });
const apply = (s: Sql, hotel: string, changes: object[]) => s`select public.suite_apply_operations(${hotel}::uuid,${s.json(changes as never)})`;
async function as(s: Sql, id: string) {
  await s`reset role`;
  await s`select set_config('request.jwt.claim.sub',${id},true),set_config('request.jwt.claims',${JSON.stringify({ sub: id, email: mail(id) })},true)`;
  await s`set local role authenticated`;
}
async function admin(s: Sql) { await s`reset role`; await s`select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','',true)`; }
async function refused(s: Sql, run: (s: Sql) => Promise<unknown>) {
  try { await s.savepoint(async sp => { await run(sp as unknown as Sql); }); } catch (e) { return String((e as { code?: string }).code); }
  return 'allowed';
}
async function upgrade(s: Sql) { for (const d of drafts) await s.unsafe(readFileSync(`docs/${d}.draft.sql`, 'utf8')); }
async function seed(s: Sql) {
  await admin(s);
  await s`insert into auth.users(id,email) values (${O},${mail(O)})`;
  const [row] = await s`insert into public.hotels(org_owner,key,name) values (${O},gen_random_uuid()::text,'Synthetic P04') returning id`;
  const hotel = String(row?.['id']);
  await s`insert into public.hotel_floors(hotel_id,number,name) values (${hotel},1,'Synthetic floor')`;
  await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'101',1,'Doble',100)`;
  for (const [id, role] of [[O,'owner'],[D,'director'],[R,'reception'],[H,'housekeeping'],[M,'maintenance'],[V,'revenue']] as const)
    await s`insert into public.hotel_members(hotel_id,user_id,role,full_name,email) values (${hotel},${id},${role}::public.hotel_role,${id},${mail(id)})`;
  await s`insert into public.hotel_guests(hotel_id,id,data) values (${hotel},${guest.id},${s.json(guest)})`;
  await s`insert into public.hotel_reservations(hotel_id,id,data) values (${hotel},${reservation.id},${s.json(reservation)})`;
  await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${task.id},${s.json(task)})`;
  await s`update public.hotel_room_operations set data=${s.json(dirty)} where hotel_id=${hotel} and id='101'`;
  await s`insert into public.hotel_budgets(hotel_id,year,months) values (${hotel},2026,array_fill(0,ARRAY[12]))`;
  const integration = uid(700);
  await s`select public.suite_create_api_integration(${integration}::uuid,${hotel}::uuid,'Synthetic integration',ARRAY['reservations:read','reservations:write','availability:read'],'sk_suite_0123456789abcdef',${'a'.repeat(64)},'v1.synthetic','v1.synthetic',${O}::uuid,'[]'::jsonb)`;
  await s`insert into public.suite_api_mappings(integration_id,hotel_id,external_code,room_number) values (${integration},${hotel},'ext101','101')`;
  await s`insert into public.suite_api_events(integration_id,hotel_id,event_id,event_type,direction,status,payload_hash) values (${integration},${hotel},'old-event','webhook.test','inbound','applied',${'a'.repeat(64)})`;
  await s`insert into public.suite_provider_revisions(provider,environment,property_id,revision_id,hotel_id,booking_code,reservation_id,revision_type) values ('booking','staging','synthetic',1,${hotel},'synthetic-code',${reservation.id},'new')`;
  return { hotel, integration };
}
async function fixture(check: (s: Sql, hotel: string, integration: string) => Promise<void>, patched = true) {
  const db = client();
  try {
    await db.begin(async tr => {
      const s = tr as unknown as Sql;
      const { hotel, integration } = await seed(s);
      if (patched) await upgrade(s);
      await check(s, hotel, integration);
      throw new Error('ROLLBACK_P04');
    });
  } catch (e) { if (!(e instanceof Error) || e.message !== 'ROLLBACK_P04') throw e; }
  finally { await db.end(); }
}
const archivedTables = [
  ['suite_provider_revisions',D], ['hotel_room_operations',H], ['hotel_guests',R], ['hotel_budgets',V],
  ['suite_api_integrations',D], ['suite_api_events',D], ['suite_api_mappings',D], ['hotels',D], ['hotel_floors',H], ['audit_log',D],
] as const;
function readTable(s: Sql, table: string, hotel: string) {
  return table === 'hotels' ? s`select * from public.hotels where id=${hotel}` : s.unsafe(`select * from public.${table} where hotel_id=$1`,[hotel]);
}

suite('P0.4 isolated security: reproduce first, then validate exact drafts', () => {
  beforeAll(async () => {
    const db=client();
    try {
      const platform=/const platform = `([\s\S]*?)`;/.exec(readFileSync('src/test/launch-flow.integration.test.ts','utf8'))?.[1];
      if (!platform) throw new Error('Missing isolated platform');
      await db.unsafe(platform);
      for (const f of readdirSync('drizzle/migrations').filter(f=>f.endsWith('.sql')).sort()) await db.unsafe(readFileSync(`drizzle/migrations/${f}`,'utf8').replaceAll('--> statement-breakpoint',''));
    } finally { await db.end(); }
  },60000);

  for (const [table, actor] of archivedTables) {
    it(`reproduces archived read in baseline: ${table}`,async()=>fixture(async(s,hotel)=> {
      await s`update public.hotels set archived=true where id=${hotel}`;
      await as(s,actor);
      expect((await readTable(s,table,hotel)).length).toBeGreaterThan(0);
    },false));
    it(`denies archived and foreign read after patch: ${table}`,async()=>fixture(async(s,hotel)=> {
      await as(s,actor);
      expect((await readTable(s,table,hotel)).length).toBeGreaterThan(0);
      await as(s,X); expect(await readTable(s,table,hotel)).toHaveLength(0);
      await admin(s); await s`update public.hotels set archived=true where id=${hotel}`;
      for (const person of [actor,D,H,M,V]) { await as(s,person); expect(await readTable(s,table,hotel)).toHaveLength(0); }
      await as(s,O);
      // Owner recovery metadata is intentionally authorized; no child operational access survives archive.
      expect((await readTable(s,table,hotel)).length).toBe(table==='hotels'?1:0);
      expect(await refused(s,sp=>sp`select public.suite_load_operations(${hotel}::uuid)`)).toBe('42501');
    }));
  }
  it('denies cross-hotel writes and archived operations for every existing job',async()=>fixture(async(s,hotel)=> {
    await as(s,X); expect(await refused(s,sp=>apply(sp,hotel,[]))).toBe('42501');
    await admin(s); await s`update public.hotels set archived=true where id=${hotel}`;
    for (const actor of [O,D,R,H,M,V]) { await as(s,actor); expect(await refused(s,sp=>apply(sp,hotel,[]))).toBe('42501'); }
    await as(s,O); await s`update public.hotels set archived=false where id=${hotel}`;
    expect((await s`select public.suite_load_operations(${hotel}::uuid) d`)[0]?.['d'].reservations).toHaveLength(1);
  }));
  it('membership in one hotel grants nothing in another company, and API writes refuse archived hotels',async()=>fixture(async(s,hotel,integration)=> {
    await admin(s); const [other]=await s`insert into public.hotels(org_owner,key,name) values (${X},'foreign-company','Foreign synthetic') returning id`;
    const foreign=String(other?.['id']);
    await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${foreign},'101',1,'Doble',100)`;
    for(const actor of [O,D,R,H,M,V]) {
      await as(s,actor); expect(await readTable(s,'hotel_rooms',foreign)).toHaveLength(0);
      expect(await refused(s,sp=>sp`select public.suite_load_operations(${foreign}::uuid)`)).toBe('42501');
      expect(await refused(s,sp=>apply(sp,foreign,[]))).toBe('42501');
      expect((await s`select public.has_hotel_role(${foreign}::uuid,${actor}::uuid,ARRAY['owner','director']::public.hotel_role[]) allowed`)[0]?.['allowed']).toBe(false);
    }
    await admin(s); await s`update public.hotels set archived=true where id=${hotel}`;
    expect(await refused(s,sp=>sp`select public.suite_apply_api_reservation(${integration}::uuid,null,'{}'::jsonb,'{}'::jsonb)`)).toBe('42501');
    expect(await refused(s,sp=>sp`select public.suite_apply_provider_reservation(${hotel}::uuid,${O}::uuid,'booking','staging','synthetic',null,'{}'::jsonb,'{}'::jsonb)`)).toBe('42501');
  }));

  it('baseline leaks private reservation notes and names to housekeeping',async()=>fixture(async(s,hotel)=> {
    await as(s,H); const d=(await s`select public.suite_load_operations(${hotel}::uuid) d`)[0]?.['d'];
    expect(d.reservations[0].notes).toBe('PRIVATE-NOTES'); expect(d.guests[0].name).toBe(guest.name);
  },false));
  it('loader and direct reads respect job and module; minimal occupancy does not expose identity, money or history',async()=>fixture(async(s,hotel)=> {
    for(const actor of [H,M]) {
      await as(s,actor); const d=(await s`select public.suite_load_operations(${hotel}::uuid) d`)[0]?.['d'];
      expect(d.guests).toEqual([]); expect(d.reservations[0]).toEqual({id:reservation.id,room:'101',inDay:10,outDay:12,status:'confirmed',stay:'finished'});
      expect(await s`select data from public.hotel_reservations where hotel_id=${hotel}`).toHaveLength(0);
    }
    for(const actor of [O,D,R,V]) { await as(s,actor); expect((await s`select public.suite_load_operations(${hotel}::uuid) d`)[0]?.['d'].reservations[0].amount).toBe(200); }
    await admin(s); await s`update public.hotel_members set modules=ARRAY['hotel'] where hotel_id=${hotel} and user_id=${R}`;
    await as(s,R); expect((await s`select public.suite_load_operations(${hotel}::uuid) d`)[0]?.['d'].guests).toEqual([]);
  }));
  it('baseline permits closed-stay reopening',async()=>fixture(async(s,hotel)=> {
    await as(s,R); await apply(s,hotel,[delta('reservations',reservation.id,reservation,{...reservation,stay:'inhouse'})]);
    expect((await s`select data->>'stay' stay from public.hotel_reservations where hotel_id=${hotel}`)[0]?.['stay']).toBe('inhouse');
  },false));
  it('rejects reopening a checked-out stay for reception, leadership and API, without rewriting history',async()=>fixture(async(s,hotel)=> {
    for(const actor of [R,D,O]) {
      await as(s,actor); expect(await refused(s,sp=>apply(sp,hotel,[delta('reservations',reservation.id,reservation,{...reservation,stay:'inhouse'})]))).toBe('23514');
    }
    await admin(s); expect(await refused(s,sp=>sp`update public.hotel_reservations set data=${sp.json({...reservation,stay:'none'})} where hotel_id=${hotel}`)).toBe('23514');
    expect((await s`select data from public.hotel_reservations where hotel_id=${hotel}`)[0]?.['data']).toEqual(reservation);
  }));
  it('baseline permits owner to add another staff account without acceptance',async()=>fixture(async(s,hotel)=> {
    await as(s,O); await s`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${X},'reception')`;
    expect((await s`select user_id from public.hotel_members where hotel_id=${hotel} and user_id=${X}`)).toHaveLength(1);
  },false));
  it('denies direct staff membership even with a forged accepting flag; valid matching invitation remains single use',async()=>fixture(async(s,hotel)=> {
    await as(s,O); await s`select set_config('suite.accepting','on',true)`;
    expect(await refused(s,sp=>sp`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${X},'reception')`)).toBe('42501');
    await s`select set_config('suite.accepting','off',true)`;
    const [inv]=await s`insert into public.hotel_invites(hotel_id,email,role) values (${hotel},${mail(X)},'reception') returning token`;
    await as(s,H); expect(await refused(s,sp=>sp`select public.suite_accept_invite(${inv?.['token']}::uuid)`)).not.toBe('allowed');
    await as(s,X);
    expect(await refused(s,sp=>sp`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${X},'reception')`)).toBe('42501');
    await s`select public.suite_accept_invite(${inv?.['token']}::uuid)`;
    expect(await refused(s,sp=>sp`select public.suite_accept_invite(${inv?.['token']}::uuid)`)).not.toBe('allowed');
    expect((await s`select user_id from public.hotel_members where hotel_id=${hotel} and user_id=${X}`)).toHaveLength(1);
  }));
  it('owner escalation described in invitation warning is NOT reproduced in baseline: creator-only guard already rejects it',async()=>fixture(async(s,hotel)=> {
    await as(s,O); expect(await refused(s,sp=>sp`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${X},'owner')`)).toBe('42501');
  },false));
  it('baseline permits maintenance to forge a task assignee label',async()=>fixture(async(s,hotel)=> {
    await admin(s); const t={...task,id:'T-m',dept:'mantenimiento'};
    await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${t.id},${s.json(t)})`;
    await as(s,M); await apply(s,hotel,[delta('tasks',t.id,t,{...t,assignee:'Coworker'})]);
    expect((await s`select data->>'assignee' a from public.hotel_tasks where hotel_id=${hotel} and id=${t.id}`)[0]?.['a']).toBe('Coworker');
  },false));
  it('verifies assignee identity; maintenance cannot assign a colleague or forge a free-task label',async()=>fixture(async(s,hotel)=> {
    const t={...task,id:'T-free',kind:'general',dept:'mantenimiento',taskDate:'2026-12-29',deadline:'18:00'};
    await as(s,M);
    expect(await refused(s,sp=>apply(sp,hotel,[delta('tasks',t.id,null,{...t,assignee:D,assigneeId:D})]))).toBe('42501');
    expect(await refused(s,sp=>apply(sp,hotel,[delta('tasks',t.id,null,{...t,assignee:'Invented coworker'})]))).toBe('42501');
    await apply(s,hotel,[delta('tasks',t.id,null,{...t,assignee:M,assigneeId:M})]);
    const legacy={...task,id:'T-legacy-m',dept:'mantenimiento'};
    await admin(s); await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${legacy.id},${s.json(legacy)})`;
    await as(s,M); expect(await refused(s,sp=>apply(sp,hotel,[delta('tasks',legacy.id,legacy,{...legacy,assignee:D})]))).toBe('42501');
  }));
  it('baseline permits cleaning completion to be reopened and self-approved with room ready',async()=>fixture(async(s,hotel)=> {
    // The deployed contract has no executor-ID field yet; an attacker can use its accepted legacy fields.
    const { cleanedByUserId: _identity, ...legacyRunning } = running;
    const { cleanedByUserId: _finishedIdentity, ...legacyFinished } = finished;
    await as(s,H); await apply(s,hotel,[delta('tasks',task.id,task,legacyRunning),delta('room_operations','101',dirty,{...dirty,hk:'cleaning'})]);
    await apply(s,hotel,[delta('tasks',task.id,legacyRunning,legacyFinished),delta('room_operations','101',{...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    await apply(s,hotel,[delta('tasks',task.id,legacyFinished,legacyRunning)]);
    await apply(s,hotel,[delta('tasks',task.id,legacyRunning,{...legacyFinished,approvedBy:'Self',approvedIso:'2026-12-29T10:21:00Z'}),delta('room_operations','101',{...dirty,hk:'inspect'},{...dirty,hk:'clean'})]);
    expect((await s`select data->>'hk' hk from public.hotel_room_operations where hotel_id=${hotel}`)[0]?.['hk']).toBe('clean');
  },false));
  it('existing 0024 blocks reopening, self-approval and room-only readiness; independent review persists with immutable history',async()=>fixture(async(s,hotel)=> {
    await as(s,H); await apply(s,hotel,[delta('tasks',task.id,task,running),delta('room_operations','101',dirty,{...dirty,hk:'cleaning'})]);
    await apply(s,hotel,[delta('tasks',task.id,running,finished),delta('room_operations','101',{...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    expect(await refused(s,sp=>apply(sp,hotel,[delta('tasks',task.id,finished,running)]))).toBe('23514');
    expect(await refused(s,sp=>apply(sp,hotel,[delta('tasks',task.id,finished,{...finished,approvedBy:'Self',approvedIso:'2026-12-29T10:21:00Z'})]))).toBe('42501');
    expect(await refused(s,sp=>apply(sp,hotel,[delta('room_operations','101',{...dirty,hk:'inspect'},{...dirty,hk:'clean'})]))).toBe('23514');
    await as(s,D); const approved={...finished,approvedBy:D,approvedByUserId:D,approvedIso:'2026-12-29T10:21:00Z'};
    await apply(s,hotel,[delta('tasks',task.id,finished,approved),delta('room_operations','101',{...dirty,hk:'inspect'},{...dirty,hk:'clean'})]);
    expect((await s`select actor from public.audit_log where hotel_id=${hotel} and action='cleaning_start'`)[0]?.['actor']).toBe(H);
    expect((await s`select actor from public.audit_log where hotel_id=${hotel} and action='cleaning_approve'`)[0]?.['actor']).toBe(D);
    expect(await refused(s,sp=>sp`update public.audit_log set actor=${H} where hotel_id=${hotel}`)).toBe('42501');
  }));
  it('baseline permits hotels and active users beyond Starter caps',async()=>fixture(async(s,hotel)=> {
    await s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${O},'starter','active')`;
    await as(s,O); await s`insert into public.hotels(org_owner,key,name) values (${O},'extra-direct','Extra')`;
    await s`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${X},'reception')`;
    expect(await s`select id from public.hotels where org_owner=${O}`).toHaveLength(2);
    expect(await s`select user_id from public.hotel_members where hotel_id=${hotel}`).toHaveLength(7);
  },false));
  it('catalog caps block direct and world-sync hotel creation; no subscription retains existing legacy access',async()=>fixture(async(s,hotel)=> {
    await s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${O},'starter','active')`;
    await as(s,O);
    expect(await refused(s,sp=>sp`insert into public.hotels(org_owner,key,name) values (${O},'extra','Extra')`)).toBe('P0001');
    const world={hotels:[{id:'extra-world',name:'Extra'}],data:{},buildings:[]};
    expect(await refused(s,sp=>sp`insert into public.company_worlds(owner_id,name,state) values (${O},'Extra',${sp.json(world)})`)).toBe('P0001');
    await admin(s); expect(await s`select id from public.hotels where org_owner=${O}`).toHaveLength(1);
    await s`delete from public.suite_subscriptions where organization_id=${O}`;
    await as(s,O); await s`insert into public.hotels(org_owner,key,name) values (${O},'legacy-extra','Legacy')`;
    expect(await s`select id from public.hotels where org_owner=${O}`).toHaveLength(2);
    expect(await s`select key from public.suite_plans where key='business'`).toHaveLength(0);
  }));
  it('staff cap rejects invite acceptance atomically and permits retry when a seat is freed',async()=>fixture(async(s,hotel)=> {
    await s`update public.hotel_members set active=false where hotel_id=${hotel} and user_id in (${D},${R})`;
    await s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${O},'starter','active')`;
    await as(s,O); const [inv]=await s`insert into public.hotel_invites(hotel_id,email,role) values (${hotel},${mail(X)},'reception') returning token`;
    await as(s,X); await s`select public.suite_accept_invite(${inv?.['token']}::uuid)`;
    await admin(s); await s`update public.hotel_members set active=false where hotel_id=${hotel} and user_id=${X}`;
    await s`update public.hotel_members set active=true where hotel_id=${hotel} and user_id=${D}`;
    expect(await refused(s,sp=>sp`update public.hotel_members set active=true where hotel_id=${hotel} and user_id=${X}`)).toBe('P0001');
    const Y=uid(110); await as(s,O); const [inv2]=await s`insert into public.hotel_invites(hotel_id,email,role) values (${hotel},${mail(Y)},'reception') returning token`;
    await as(s,Y); expect(await refused(s,sp=>sp`select public.suite_accept_invite(${inv2?.['token']}::uuid)`)).toBe('P0001');
    await admin(s); expect((await s`select accepted_at from public.hotel_invites where token=${inv2?.['token']}`)[0]?.['accepted_at']).toBeNull();
    await s`update public.hotel_members set active=false where hotel_id=${hotel} and user_id=${D}`;
    await as(s,Y); await s`select public.suite_accept_invite(${inv2?.['token']}::uuid)`;
  }));
  it('baseline pending API event is replayed forever after missing mapping',async()=>fixture(async(s,_hotel,integration)=> {
    await s`select public.suite_api_claim_event(${integration}::uuid,'pending','booking.created',${'b'.repeat(64)})`;
    await s`select public.suite_api_finish_event(${integration}::uuid,'pending','pending',422,'room_type_unmapped',null,'{}'::jsonb)`;
    expect((await s`select public.suite_api_claim_event(${integration}::uuid,'pending','booking.created',${'b'.repeat(64)}) d`)[0]?.['d'].kind).toBe('replay');
  },false));
  it('pending API retry is reclaimable, duplicate processing is busy, applied result is replayed and changed payload conflicts',async()=>fixture(async(s,_hotel,integration)=> {
    await s`select public.suite_api_claim_event(${integration}::uuid,'pending','booking.created',${'b'.repeat(64)})`;
    await s`select public.suite_api_finish_event(${integration}::uuid,'pending','pending',422,'room_type_unmapped',null,'{}'::jsonb)`;
    const claim=async(hash='b'.repeat(64))=>(await s`select public.suite_api_claim_event(${integration}::uuid,'pending','booking.created',${hash}) d`)[0]?.['d'].kind;
    expect(await claim()).toBe('claimed'); expect(await claim()).toBe('busy'); expect(await claim('c'.repeat(64))).toBe('conflict');
    await s`select public.suite_api_finish_event(${integration}::uuid,'pending','applied',200,null,'R-p04','{"ok":true}'::jsonb)`;
    expect(await claim()).toBe('replay');
    expect((await s`select attempts from public.suite_api_events where event_id='pending'`)[0]?.['attempts']).toBe(2);
    await s`update public.hotels set archived=true where id=${_hotel}`;
    expect(await refused(s,sp=>sp`select public.suite_api_claim_event(${integration}::uuid,'new','booking.created',${'b'.repeat(64)})`)).not.toBe('allowed');
  }));
  it('zero manual amount remains allowed pending an explicit commercial authorization policy',async()=>fixture(async(s,hotel)=> {
    await as(s,R); await apply(s,hotel,[delta('reservations',reservation.id,reservation,{...reservation,amount:0})]);
    expect((await s`select data->>'amount' amount from public.hotel_reservations where hotel_id=${hotel}`)[0]?.['amount']).toBe('0');
  }));
  it('preserves every existing row during exact draft application',async()=>fixture(async(s,hotel)=> {
    await admin(s); const tables=['hotels','hotel_rooms','hotel_guests','hotel_reservations','hotel_tasks','hotel_members'];
    const before=await Promise.all(tables.map(t=>t==='hotels'?s`select to_jsonb(t) d from public.hotels t where id=${hotel}`:s.unsafe(`select to_jsonb(t) d from public.${t} t where hotel_id=$1 order by to_jsonb(t)::text`,[hotel])));
    await upgrade(s);
    expect(await Promise.all(tables.map(t=>t==='hotels'?s`select to_jsonb(t) d from public.hotels t where id=${hotel}`:s.unsafe(`select to_jsonb(t) d from public.${t} t where hotel_id=$1 order by to_jsonb(t)::text`,[hotel])))).toEqual(before);
  },false));
  it('exact P04 bundle and rollback preserve rows and restore effective policies, function privileges and role checks',async()=>fixture(async(s,hotel)=> {
    await admin(s);
    const tables=['hotels','hotel_rooms','hotel_guests','hotel_reservations','hotel_tasks','hotel_members','audit_log'];
    const rows=()=>Promise.all(tables.map(t=>t==='hotels'?s`select to_jsonb(t) d from public.hotels t where id=${hotel}`:s.unsafe(`select to_jsonb(t) d from public.${t} t where hotel_id=$1 order by to_jsonb(t)::text`,[hotel])));
    const grants=()=>s`select c.relname,r.role,p.privilege,has_table_privilege(r.role,c.oid,p.privilege) allowed from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join (values ('anon'),('authenticated'),('service_role')) r(role) cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege) where n.nspname='public' and c.relkind='r' order by 1,2,3`;
    const policies=()=>s`select * from pg_policies where schemaname='public' order by tablename,policyname`;
    const functions=()=>s`select p.oid::regprocedure::text name,p.prosecdef,p.proacl::text acl,p.provolatile from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1`;
    const beforeRows=await rows(),beforeGrants=await grants(),beforePolicies=await policies(),beforeFunctions=await functions();
    const withoutEnvelope=(path:string)=>readFileSync(path,'utf8').replace(/^BEGIN;\s*/m,'').replace(/^COMMIT;\s*/m,'');
    await s.unsafe(withoutEnvelope('docs/0025_p04_bundle.draft.sql'));
    expect(await rows()).toEqual(beforeRows);
    expect((await grants()).filter(r=>r['role']==='anon' && r['allowed'])).toHaveLength(0);
    await s.unsafe(withoutEnvelope('docs/0025_p04_rollback.draft.sql'));
    expect(await rows()).toEqual(beforeRows); expect(await grants()).toEqual(beforeGrants); expect(await policies()).toEqual(beforePolicies); expect(await functions()).toEqual(beforeFunctions);
    await s`update public.hotels set archived=true where id=${hotel}`;
    await as(s,D); expect(await readTable(s,'hotel_guests',hotel)).toHaveLength(1);
  },false));

  it('real simultaneous writes: one cleaning start, one final hotel slot and one final staff seat',async()=> {
    const db=client(); let hotel='';
    try {
      await db.begin(async tr=> { const s=tr as unknown as Sql; const data=await seed(s); hotel=data.hotel; await upgrade(s);
        await s`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${uid(120)},'housekeeping')`;
        await s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${O},'professional','active')`;
        await s`insert into public.hotels(org_owner,key,name) values (${O},'capacity-existing','Existing')`;
      });
      const run=async(actor:string,step:(s:Sql)=>Promise<unknown>)=> {
        const c=client(); try { await c.begin(async tr=> { const s=tr as unknown as Sql; await as(s,actor); await step(s); }); return 'committed'; }
        catch(e) { return String((e as {code?:string}).code); } finally { await c.end(); }
      };
      const start=(actor:string)=>run(actor,s=>apply(s,hotel,[delta('tasks',task.id,task,{...running,cleanedByUserId:actor}),delta('room_operations','101',dirty,{...dirty,hk:'cleaning'})]));
      expect((await Promise.all([start(H),start(uid(120))])).sort()).toEqual(['40001','committed']);
      expect((await db`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_start'`)[0]?.['n']).toBe(1);
      expect((await Promise.all(['race-a','race-b'].map(key=>run(O,s=>s`insert into public.hotels(org_owner,key,name) values (${O},${key},'Race')`)))).sort()).toEqual(['P0001','committed']);
      expect((await db`select count(*)::int n from public.hotels where org_owner=${O} and not archived`)[0]?.['n']).toBe(3);
      const org=uid(500); let staffHotel=''; const tokens:string[]=[];
      await db.begin(async tr=> { const s=tr as unknown as Sql; await admin(s);
        const [h]=await s`insert into public.hotels(org_owner,key,name) values (${org},'staff-race','Staff race') returning id`; staffHotel=String(h?.['id']);
        for(const person of [uid(501),uid(502),uid(503)]) await s`insert into public.hotel_members(hotel_id,user_id,role) values (${staffHotel},${person},'reception')`;
        await s`insert into public.suite_subscriptions(organization_id,plan_key,status) values (${org},'starter','active')`;
        for(const person of [uid(504),uid(505)]) { const [inv]=await s`insert into public.hotel_invites(hotel_id,email,role) values (${staffHotel},${mail(person)},'reception') returning token`; tokens.push(String(inv?.['token'])); }
      });
      expect((await Promise.all([uid(504),uid(505)].map((person,i)=>run(person,s=>s`select public.suite_accept_invite(${tokens[i]!}::uuid)`)))).sort()).toEqual(['P0001','committed']);
      expect((await db`select count(*)::int n from public.hotel_members where hotel_id=${staffHotel} and active`)[0]?.['n']).toBe(4);
      expect((await db`select count(*)::int n from public.hotel_invites where hotel_id=${staffHotel} and accepted_at is not null`)[0]?.['n']).toBe(1);
    } finally { await db.end(); }
  },60000);

});
