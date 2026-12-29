import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';

const connection = process.env['PHASE2_TEST_DATABASE_URL'];
if (connection) {
  const url = new URL(connection);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/suite_phase2_test') throw new Error('Phase 2 requires disposable local suite_phase2_test');
}
const suite = connection ? describe : describe.skip;
const client = () => { if (!connection) throw new Error('Missing local connection'); return postgres(connection, { max: 1, onnotice: () => {} }); };
type Sql = postgres.TransactionSql;
const O = '00000000-0000-4000-9000-000000000001';
const H = '00000000-0000-4000-9000-000000000002';
const H2 = '00000000-0000-4000-9000-000000000003';
const D = '00000000-0000-4000-9000-000000000004';
const task = { id: 'T-p2', room: '101', title: 'Limpieza', comments: 'Baño', priority: 'media', day: 0, dueDate: '2026-12-25', assignee: 'Ana', dept: 'housekeeping', status: 'pendiente' };
const dirty = { number: '101', hk: 'dirty', oos: false };
const running = { ...task, status: 'en_proceso', startedAt: '10:00', startedIso: '2026-12-25T09:00:00Z', cleanedBy: 'Ana' };
const finished = { ...running, status: 'completada', endedAt: '10:20', endedIso: '2026-12-25T09:20:00Z', durationSec: 1200 };
const apply = (s: Sql, hotel: string, changes: object[]) => s`select public.suite_apply_operations(${hotel}::uuid,${s.json(changes as never)})`;
const change = (before: object, after: object) => ({ entity: 'tasks', id: task.id, before, after });
const roomChange = (before: object, after: object) => ({ entity: 'room_operations', id: '101', before, after });
async function as(s: Sql, uid: string) {
  await s`reset role`;
  await s`select set_config('request.jwt.claim.sub',${uid},true), set_config('request.jwt.claims',${JSON.stringify({ sub: uid, email: `${uid}@example.invalid` })},true)`;
  await s`set local role authenticated`;
}
async function admin(s: Sql) { await s`reset role`; await s`select set_config('request.jwt.claim.sub','',true)`; }
async function fixture(check: (s: Sql, hotel: string) => Promise<void>) {
  const db = client();
  try {
    await db.begin(async s => {
      await admin(s);
      const [hotel] = await s`insert into public.hotels(org_owner,key,name) values (${O},gen_random_uuid()::text,'Only isolated phase 2') returning id`;
      const id = String(hotel?.['id']);
      await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${id},'101',1,'Doble',100)`;
      await s`insert into public.hotel_members(hotel_id,user_id,role,full_name) values (${id},${H},'housekeeping','Ana'),(${id},${H2},'housekeeping','Beto'),(${id},${D},'director','Otra persona')`;
      await s`update public.hotel_room_operations set data=${s.json(dirty)} where hotel_id=${id} and id='101'`;
      await s`insert into public.hotel_tasks(hotel_id,id,data) values (${id},${task.id},${s.json(task)})`;
      await check(s as unknown as Sql, id);
      throw new Error('ROLLBACK_PHASE2');
    });
  } catch (e) { if (!(e instanceof Error) || e.message !== 'ROLLBACK_PHASE2') throw e; }
  finally { await db.end(); }
}
async function denied(s: Sql, action: (s: Sql) => Promise<unknown>) {
  try { await s.savepoint(async sp => { await action(sp as unknown as Sql); }); }
  catch (e) { return String((e as { code?: string }).code); }
  return 'allowed';
}

suite('Phase 2 local safety, production schema and narrow drafts', () => {
  beforeAll(async () => {
    const db = client();
    try {
      const source = readFileSync('src/test/launch-flow.integration.test.ts','utf8');
      const platform = /const platform = `([\s\S]*?)`;/.exec(source)?.[1];
      if (!platform) throw new Error('Missing isolated platform fixture');
      await db.unsafe(platform);
      for (const file of readdirSync('drizzle/migrations').filter(f => f.endsWith('.sql')).sort()) await db.unsafe(readFileSync(`drizzle/migrations/${file}`,'utf8').replaceAll('--> statement-breakpoint',''));
      // Existing pre-0024 legacy rows must remain byte-for-byte unchanged.
      await db`insert into public.hotels(id,org_owner,key,name) values ('00000000-0000-4000-9000-000000000090',${O},'legacy-p2','Legacy isolated')`;
      await db`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values ('00000000-0000-4000-9000-000000000090','101',1,'Doble',100)`;
      await db`insert into public.hotel_members(hotel_id,user_id,role) values ('00000000-0000-4000-9000-000000000090',${D},'director')`;
      await db`insert into public.hotel_tasks(hotel_id,id,data) values ('00000000-0000-4000-9000-000000000090','T-legacy',${db.json({...task,id:'T-legacy',status:'completada',startedAt:'09:00',endedAt:'09:20'})})`;
      const before=await db`select data,version,updated_at from public.hotel_tasks where id='T-legacy'`;
      await db.unsafe(readFileSync('docs/0024_operations_permissions.draft.sql','utf8'));
      expect(await db`select data,version,updated_at from public.hotel_tasks where id='T-legacy'`).toEqual(before);
    } finally { await db.end(); }
  }, 60000);

  it('revokes anonymous table access without changing authenticated, service, policies or function privileges', async () => {
    const db = client();
    try { await db.begin(async s => {
      const before = await s`select c.relname, c.relacl::text acl from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by c.relname`;
      expect(before).toHaveLength(27);
      const privileges = () => s`select c.relname, r.role, p.privilege, has_table_privilege(r.role,c.oid,p.privilege) allowed from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join (values ('authenticated'),('service_role')) r(role) cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(privilege) where n.nspname='public' and c.relkind='r' order by 1,2,3`;
      const functions = () => s`select p.oid::regprocedure::text name,p.proacl::text acl,p.prosecdef,pg_get_functiondef(p.oid) definition from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by 1`;
      const policies = () => s`select * from pg_policies where schemaname='public' order by tablename,policyname`;
      const authBefore = await privileges(), fnBefore = await functions(), policiesBefore = await policies();
      await s.unsafe(readFileSync('docs/anon-table-privileges.draft.sql','utf8'));
      expect(await privileges()).toEqual(authBefore);
      expect(await functions()).toEqual(fnBefore);
      expect(await policies()).toEqual(policiesBefore);
      expect(await s`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and has_table_privilege('anon',c.oid,'SELECT')`).toHaveLength(0);
      await s`set local role anon`;
      expect(await denied(s as unknown as Sql, sp => sp`select * from public.hotels`)).toBe('42501');
      await s`reset role`;
      await s`set local role service_role`;
      expect(await s`select * from public.suite_api_integrations`).toHaveLength(0);
      throw new Error('ROLLBACK_PHASE2');
    }); } catch(e) { if (!(e instanceof Error) || e.message !== 'ROLLBACK_PHASE2') throw e; } finally { await db.end(); }
  });

  it('commits cleaning start and finish; fresh connections and supervisor load the saved timer', async () => {
    const db = client(); let hotel = '';
    try {
      await db.begin(async s => {
        await admin(s as unknown as Sql);
        const [row] = await s`insert into public.hotels(org_owner,key,name) values (${O},gen_random_uuid()::text,'Committed isolated cycle') returning id`;
        hotel = String(row?.['id']);
        await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'101',1,'Doble',100)`;
        await s`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${H},'housekeeping'),(${hotel},${D},'director')`;
        await s`update public.hotel_room_operations set data=${s.json(dirty)} where hotel_id=${hotel} and id='101'`;
        await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${task.id},${s.json(task)})`;
        await as(s as unknown as Sql,H);
        await apply(s as unknown as Sql,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
      });
      await db.end();
      const fresh = client();
      try {
        await fresh.begin(async s => {
          await as(s as unknown as Sql,H);
          expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(running);
          expect((await s`select data->>'hk' hk from public.hotel_room_operations where hotel_id=${hotel}`)[0]?.['hk']).toBe('cleaning');
          await apply(s as unknown as Sql,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
        });
        await fresh.begin(async s => {
          await as(s as unknown as Sql,D);
          const loaded = (await s`select public.suite_load_operations(${hotel}::uuid) d`)[0]?.['d'];
          expect(loaded.tasks[0]).toEqual(finished);
        });
      } finally { await fresh.end(); }
    } finally { await db.end(); }
  });

  it('rejects stale double starts and finishes and a second employee using the same snapshot', async () => fixture(async(s,hotel) => {
    await as(s,H);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,running)]))).toBe('40001');
    await as(s,H2);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,{...running,cleanedBy:'Beto'})]))).toBe('40001');
    await as(s,H);
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,finished)]))).toBe('40001');
  }));

  it('rolls back the whole batch on a denied room change and permits a clean retry', async () => fixture(async(s,hotel)=> {
    await as(s,H);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,running),roomChange(dirty,{...dirty,oos:true})]))).toBe('42501');
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(task);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(running);
  }));

  it('consolidated change lets housekeeping create only its department, keeps updates restricted and forbids deletion', async () => fixture(async(s,hotel)=> {
    // Creation permission is tested on a free second room, not a duplicate open cycle.
    await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'102',1,'Doble',100)`;
    const created = {...task,id:'T-created',room:'102'};
    await as(s,H);
    await apply(s,hotel,[{entity:'tasks',id:created.id,before:null,after:created}]);
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel} and id=${created.id}`)[0]?.['data']).toEqual(created);
    expect(await denied(s,sp=>apply(sp,hotel,[{entity:'tasks',id:'T-other',before:null,after:{...created,id:'T-other',dept:'recepcion'}}]))).toBe('42501');
    expect(await denied(s,sp=>apply(sp,hotel,[{entity:'tasks',id:created.id,before:created,after:{...created,title:'Alterada'}}]))).toBe('42501');
    expect(await denied(s,sp=>apply(sp,hotel,[{entity:'tasks',id:created.id,before:created,after:null}]))).toBe('42501');
    await as(s,'00000000-0000-4000-9000-000000000099');
    expect(await denied(s,sp=>apply(sp,hotel,[{entity:'tasks',id:'T-outsider',before:null,after:{...created,id:'T-outsider'}}]))).toBe('42501');
  }));

  it('requires a saved start before a cleaning task can finish (acceptance regression)', async () => fixture(async(s,hotel)=> {
    await as(s,H);
    const noStart = {...task,status:'completada',endedIso:'2026-12-25T09:20:00Z'};
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,noStart)]))).not.toBe('allowed');
  }));

  it('records cleaning start and finish in persistent audit history (acceptance regression)', async () => fixture(async(s,hotel)=> {
    await as(s,H);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    await as(s,D);
    expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and entity='hotel_tasks'`)[0]?.['n']).toBeGreaterThanOrEqual(3);
  }));

  it('rejects expired and revoked invitations without granting membership', async () => fixture(async(s,hotel)=> {
    const expiredUid = '00000000-0000-4000-9000-000000000088';
    const revokedUid = '00000000-0000-4000-9000-000000000089';
    const mail = (uid: string) => `${uid}@example.invalid`;
    const [expired] = await s`insert into public.hotel_invites(hotel_id,email,role,expires_at) values (${hotel},${mail(expiredUid)},'housekeeping',now()-interval '1 day') returning token`;
    const [revoked] = await s`insert into public.hotel_invites(hotel_id,email,role) values (${hotel},${mail(revokedUid)},'housekeeping') returning token`;
    await s`update public.hotel_invites set revoked_at=now() where hotel_id=${hotel} and email=${mail(revokedUid)}`;
    await as(s,expiredUid);
    expect((await s`select public.suite_invite_info(${expired?.['token']}::uuid) d`)[0]?.['d'].status).toBe('expired');
    expect(await denied(s,sp=>sp`select public.suite_accept_invite(${expired?.['token']}::uuid)`)).not.toBe('allowed');
    await as(s,revokedUid);
    expect((await s`select public.suite_invite_info(${revoked?.['token']}::uuid) d`)[0]?.['d'].status).toBe('revoked');
    expect(await denied(s,sp=>sp`select public.suite_accept_invite(${revoked?.['token']}::uuid)`)).not.toBe('allowed');
    await admin(s);
    expect(await s`select user_id from public.hotel_members where hotel_id=${hotel} and user_id in (${expiredUid},${revokedUid})`).toHaveLength(0);
  }));

  it('a refused network connection cannot persist a write; reconnecting permits retry', async () => fixture(async(s,hotel)=> {
    if (!connection) throw new Error('Missing local connection');
    const unavailable = new URL(connection); unavailable.port = '1';
    const offline = postgres(unavailable.toString(),{max:1,connect_timeout:1});
    try { await expect(offline`select public.suite_apply_operations(${hotel}::uuid,${offline.json([change(task,running)] as never)})`).rejects.toMatchObject({code:'ECONNREFUSED'}); }
    finally { await offline.end(); }
    await as(s,H);
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(task);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(running);
  }));

  it('two simultaneous employees cannot both commit the same cleaning start', async () => {
    const db = client(); let hotel = '';
    try {
      await db.begin(async s => {
        await admin(s as unknown as Sql);
        const [row] = await s`insert into public.hotels(org_owner,key,name) values (${O},gen_random_uuid()::text,'Concurrent isolated cycle') returning id`;
        hotel=String(row?.['id']);
        await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'101',1,'Doble',100)`;
        await s`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${H},'housekeeping'),(${hotel},${H2},'housekeeping')`;
        await s`update public.hotel_room_operations set data=${s.json(dirty)} where hotel_id=${hotel} and id='101'`;
        await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${task.id},${s.json(task)})`;
      });
      const start = async(uid:string,name:string) => {
        const employee = client();
        try { await employee.begin(async s => {
          await as(s as unknown as Sql,uid);
          await apply(s as unknown as Sql,hotel,[change(task,{...running,cleanedBy:name}),roomChange(dirty,{...dirty,hk:'cleaning'})]);
        }); return 'committed'; }
        catch(e) { return String((e as {code?:string}).code); }
        finally { await employee.end(); }
      };
      expect((await Promise.all([start(H,'Ana'),start(H2,'Beto')])).sort()).toEqual(['40001','committed']);
      expect(Number((await db`select version from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['version'])).toBe(2);
    } finally { await db.end(); }
  });

  it('rejects a second start with fresh data, a second finish, invalid dates and room-only completion', async () => fixture(async(s,hotel) => {
    await as(s,H);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,{...running,startedIso:'2026-12-25T09:01:00Z'})]))).toBe('23514');
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,{...finished,endedIso:'2026-12-25T08:59:00Z'})]))).toBe('23514');
    expect(await denied(s,sp=>apply(sp,hotel,[roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]))).toBe('23514');
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,finished)]))).toBe('23514');
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(finished,{...finished,endedIso:'2026-12-25T09:21:00Z',durationSec:1260})]))).toBe('23514');
    expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_finish'`)[0]?.['n']).toBe(1);
  }));

  it('keeps history immutable, hotel scoped and stamped with the verified starter and finisher', async () => fixture(async(s,hotel) => {
    await as(s,H);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    await as(s,H2);
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    const events = await s`select actor,action,before,after from public.audit_log where hotel_id=${hotel} and entity='hotel_tasks' order by id`;
    expect(events.map(e=>e['action'])).toEqual(['cleaning_created','cleaning_start','cleaning_finish']);
    expect(events.map(e=>e['actor'])).toEqual([null,H,H2]);
    expect(events[1]?.['before'].status).toBe('pendiente');
    expect(events[2]?.['after'].endedIso).toBe(finished.endedIso);
    expect(await denied(s,sp=>sp`update public.audit_log set actor=${O} where hotel_id=${hotel}`)).toBe('42501');
    expect(await denied(s,sp=>sp`delete from public.audit_log where hotel_id=${hotel}`)).toBe('42501');
    expect(await denied(s,sp=>sp`insert into public.audit_log(hotel_id,entity,entity_key,action) values (${hotel},'hotel_tasks','fake','cleaning_finish')`)).toBe('42501');
    await as(s,'00000000-0000-4000-9000-000000000099');
    expect(await s`select * from public.audit_log where hotel_id=${hotel}`).toHaveLength(0);
    expect(await s`select * from public.hotel_tasks where hotel_id=${hotel}`).toHaveLength(0);
  }));

  it('approves once and returns a later cycle without changing the finished cycle', async () => fixture(async(s,hotel) => {
    await as(s,H);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    await as(s,D);
    const approved={...finished,approvedBy:'Directora',approvedIso:'2026-12-25T09:25:00Z'};
    await apply(s,hotel,[change(finished,approved),roomChange({...dirty,hk:'inspect'},{...dirty,hk:'clean'})]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(approved,{...approved,returnedBy:'Directora',returnedIso:'2026-12-25T09:26:00Z'})]))).toBe('23514');
    expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_approve'`)[0]?.['n']).toBe(1);
  }));

  it('does not create false audit events on a rejected batch and preserves history through retry', async () => fixture(async(s,hotel) => {
    await as(s,H);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning',oos:true})]))).toBe('42501');
    expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_start'`)[0]?.['n']).toBe(0);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_start'`)[0]?.['n']).toBe(1);
  }));

  it('enforces task department updates, authorized description and cross-hotel isolation', async () => fixture(async(s,hotel) => {
    await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'102',1,'Doble',100)`;
    const maintenance={...task,id:'T-maint',room:'102',dept:'mantenimiento'};
    await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${maintenance.id},${s.json(maintenance)})`;
    await as(s,H);
    // SELECT permits reading; SELECT FOR UPDATE additionally filters by UPDATE RLS.
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel} and id=${maintenance.id}`)[0]?.['data']).toEqual(maintenance);
    expect(await s`select data from public.hotel_tasks where hotel_id=${hotel} and id=${maintenance.id} for update`).toHaveLength(0);
    expect(await denied(s,sp=>apply(sp,hotel,[{entity:'tasks',id:maintenance.id,before:maintenance,after:{...maintenance,status:'en_proceso'}}]))).toBe('42501');
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,{...task,comments:'Unauthorized edit'})]))).toBe('42501');
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    await as(s,D);
    const managed={...running,comments:'Supervisor review'};
    await apply(s,hotel,[change(running,managed)]);
    expect((await s`select data->>'comments' comments from public.hotel_tasks where hotel_id=${hotel} and id=${task.id}`)[0]?.['comments']).toBe('Supervisor review');
    await as(s,'00000000-0000-4000-9000-000000000099');
    expect(await denied(s,sp=>apply(sp,hotel,[change(managed,finished)]))).toBe('42501');
  }));

  it('preserves legacy completed cycles and allows unrelated supervisor edits without fabricated timers', async () => {
    const db=client();
    try { await db.begin(async s => {
      await as(s as unknown as Sql,D);
      const hotel='00000000-0000-4000-9000-000000000090';
      const prior=(await s`select data from public.hotel_tasks where hotel_id=${hotel} and id='T-legacy'`)[0]?.['data'];
      await apply(s as unknown as Sql,hotel,[{entity:'tasks',id:'T-legacy',before:prior,after:{...prior,comments:'Reviewed legacy record'}}]);
      const after=(await s`select data from public.hotel_tasks where hotel_id=${hotel} and id='T-legacy'`)[0]?.['data'];
      expect(after.startedIso).toBeUndefined(); expect(after.endedIso).toBeUndefined();
      expect(after.comments).toBe('Reviewed legacy record');
      expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action in ('cleaning_start','cleaning_finish')`)[0]?.['n']).toBe(0);
    }); } finally { await db.end(); }
  });

  it('two concurrent finishers commit once with exactly one finish event', async () => {
    const db=client(); let hotel='';
    try {
      await db.begin(async s => {
        await admin(s as unknown as Sql);
        const [row]=await s`insert into public.hotels(org_owner,key,name) values (${O},gen_random_uuid()::text,'Concurrent finish') returning id`;
        hotel=String(row?.['id']);
        await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'101',1,'Doble',100)`;
        await s`insert into public.hotel_members(hotel_id,user_id,role) values (${hotel},${H},'housekeeping'),(${hotel},${H2},'housekeeping')`;
        await s`update public.hotel_room_operations set data=${s.json(dirty)} where hotel_id=${hotel} and id='101'`;
        await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${task.id},${s.json(task)})`;
        await as(s as unknown as Sql,H);
        await apply(s as unknown as Sql,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
      });
      const finish=async(uid:string) => {
        const employee=client();
        try { await employee.begin(async s => {
          await as(s as unknown as Sql,uid);
          await apply(s as unknown as Sql,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
        }); return 'committed'; }
        catch(e) { return String((e as {code?:string}).code); }
        finally { await employee.end(); }
      };
      expect((await Promise.all([finish(H),finish(H2)])).sort()).toEqual(['40001','committed']);
      expect((await db`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_finish'`)[0]?.['n']).toBe(1);
      expect((await db`select data from public.hotel_tasks where hotel_id=${hotel} and id=${task.id}`)[0]?.['data']).toEqual(finished);
      expect((await db`select data->>'hk' hk from public.hotel_room_operations where hotel_id=${hotel}`)[0]?.['hk']).toBe('inspect');
    } finally { await db.end(); }
  });

  it('lost finish transaction rolls back; a new shift retries and persists without moving the cycle', async () => fixture(async(s,hotel) => {
    await as(s,H);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    await expect(s.savepoint(async sp => {
      await apply(sp as unknown as Sql,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
      throw new Error('simulated connection rollback before commit');
    })).rejects.toThrow('simulated connection rollback before commit');
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel} and id=${task.id}`)[0]?.['data']).toEqual(running);
    expect((await s`select count(*)::int n from public.audit_log where hotel_id=${hotel} and action='cleaning_finish'`)[0]?.['n']).toBe(0);
    await as(s,D);
    await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'102',1,'Doble',100)`;
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,{...running,room:'102'})]))).toBe('23514');
    await as(s,H2);
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    expect((await s`select actor from public.audit_log where hotel_id=${hotel} and action='cleaning_finish'`)[0]?.['actor']).toBe(H2);
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,finished)]))).toBe('40001');
  }));

  it('rejects role escalation and cross-hotel writes without changing membership', async () => fixture(async(s,hotel) => {
    await as(s,H);
    // UPDATE may be filtered to zero rows; verify actual stored membership too.
    await s`update public.hotel_members set role='owner' where hotel_id=${hotel} and user_id=${H}`;
    await as(s,D);
    expect((await s`select role from public.hotel_members where hotel_id=${hotel} and user_id=${H}`)[0]?.['role']).toBe('housekeeping');
    await admin(s);
    const [other]=await s`insert into public.hotels(org_owner,key,name) values (${D},gen_random_uuid()::text,'Other tenant') returning id`;
    await as(s,H);
    expect(await denied(s,sp=>apply(sp,String(other?.['id']),[change(task,running)]))).toBe('42501');
    expect(await s`select * from public.hotel_rooms where hotel_id=${String(other?.['id'])}`).toHaveLength(0);
  }));


  // ---- Maintenance, incidents and every role against the consolidated change ----
  const R = '00000000-0000-4000-9000-000000000011', M = '00000000-0000-4000-9000-000000000012', V = '00000000-0000-4000-9000-000000000013';
  const mt = { id: 'T-m1', room: '101', title: 'Fontanería: grifo', comments: 'Grifo', priority: 'alta', day: 0, deadline: '12:00', assignee: '', dept: 'mantenimiento', status: 'pendiente', kind: 'mantenimiento', incidentId: 'I-m1' };
  const inc = { id: 'I-m1', room: '101', category: 'Fontanería', description: 'Grifo', photo: false, blocking: true, status: 'abierta', createdAt: '10:00', reporter: 'Ana', assignee: '', taskId: 'T-m1' };
  const row = (entity: string, id: string, before: object | null, after: object | null) => ({ entity, id, before, after });
  const report = [row('tasks', mt.id, null, mt), row('incidents', inc.id, null, inc)];
  const mt2 = { ...mt, status: 'en_proceso', startedAt: '10:05', assignee: 'Luis' }, inc2 = { ...inc, status: 'en_proceso', startedAt: '10:05' };
  const mt3 = { ...mt2, status: 'completada', endedAt: '10:30' }, inc3 = { ...inc2, status: 'resuelta', arrivedAt: '10:30', resolvedAt: '10:30' };
  const begin = [row('tasks', mt.id, mt, mt2), row('incidents', inc.id, inc, inc2)];
  const close = [row('tasks', mt.id, mt2, mt3), row('incidents', inc.id, inc2, inc3)];
  const staff = async (s: Sql, hotel: string) => { await admin(s); await s`insert into public.hotel_members(hotel_id,user_id,role,full_name) values (${hotel},${R},'reception','Recepción'),(${hotel},${M},'maintenance','Luis'),(${hotel},${V},'revenue','Revenue')`; };
  const actions = async (s: Sql, hotel: string) => (await s`select action, actor from public.audit_log where hotel_id=${hotel} and entity in ('hotel_tasks','hotel_incidents') order by id`).map(x => String(x['action']));

  it('housekeeping reports an incident; maintenance starts and resolves it; the history keeps every step', async () => fixture(async (s, hotel) => {
    await staff(s, hotel); await as(s, H);
    await apply(s, hotel, report);
    // Reporting gives no right to run or delete the maintenance work.
    expect(await denied(s, sp => apply(sp, hotel, begin))).toBe('42501');
    expect(await denied(s, sp => apply(sp, hotel, [row('tasks', mt.id, mt, null)]))).toBe('42501');
    await as(s, M);
    await apply(s, hotel, begin); await apply(s, hotel, close);
    expect(await denied(s, sp => apply(sp, hotel, [row('tasks', mt.id, mt3, { ...mt3, status: 'en_proceso' })]))).toBe('23514');
    const own = await actions(s, hotel);
    expect(own).toEqual(['maintenance_created', 'incident_reported', 'maintenance_start', 'incident_start', 'maintenance_finish', 'incident_resolved']);
    await as(s, H);
    expect((await actions(s, hotel)).some(a => a.startsWith('maintenance') || a.startsWith('incident'))).toBe(false);
    await as(s, R); expect(await actions(s, hotel)).toContain('incident_resolved');
    await as(s, V); expect(await actions(s, hotel)).toHaveLength(0);
    await as(s, D);
    expect((await s`select actor from public.audit_log where hotel_id=${hotel} and action='maintenance_finish'`)[0]?.['actor']).toBe(M);
    expect(await denied(s, sp => sp`delete from public.audit_log where hotel_id=${hotel}`)).toBe('42501');
  }));

  it('refuses invented, half-saved or mismatched incidents', async () => fixture(async (s, hotel) => {
    await staff(s, hotel);
    await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'102',1,'Doble',100)`;
    await as(s, H);
    expect(await denied(s, sp => apply(sp, hotel, [report[0]!]))).toBe('23514');
    expect(await denied(s, sp => apply(sp, hotel, [report[1]!]))).toBe('23514');
    expect(await denied(s, sp => apply(sp, hotel, [report[0]!, row('incidents', inc.id, null, { ...inc, room: '102' })]))).toBe('23514');
    expect(await denied(s, sp => apply(sp, hotel, [row('tasks', mt.id, null, { ...mt, status: 'completada', endedAt: '10:00' }), row('incidents', inc.id, null, { ...inc, status: 'resuelta' })]))).toBe('23514'); // cycle rule fires before RLS
    await apply(s, hotel, report);
    await as(s, M);
    expect(await denied(s, sp => apply(sp, hotel, [begin[0]!]))).toBe('23514');
    expect(await denied(s, sp => apply(sp, hotel, [begin[1]!]))).toBe('23514');
    expect(await denied(s, sp => apply(sp, hotel, [row('tasks', mt.id, mt, mt3), row('incidents', inc.id, inc, inc3)]))).toBe('23514');
    expect(await actions(s, hotel)).toEqual(['maintenance_created', 'incident_reported']);
  }));

  it('each role performs only its own operations', async () => fixture(async (s, hotel) => {
    await staff(s, hotel);
    await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'102',1,'Doble',100)`;
    const guest = { id: 'g1', name: 'Huésped' }, stay = { id: 'R1', guestId: 'g1', room: '102', inDay: 5, outDay: 7, pax: 1, amount: 100, status: 'confirmed', stay: 'none' };
    const clean = { ...task, id: 'T-role', room: '102' }, desk = { ...clean, dept: 'recepcion', assignee: '' }, oos = { number: '102', hk: 'clean', oos: false };
    const steps: Record<string, object[]> = {
      booking: [row('guests', 'g1', null, guest), row('reservations', 'R1', null, stay)],
      cleaning: [row('tasks', clean.id, null, clean)], deskTask: [row('tasks', desk.id, null, desk)],
      incident: report, block: [row('room_operations', '102', oos, { ...oos, oos: true })],
      assign: [row('tasks', task.id, task, { ...task, assignee: 'Otra persona', priority: 'alta' })],
      remove: [row('tasks', task.id, task, null)],
    };
    const expected: Record<string, string[]> = {
      [O]: Object.keys(steps), [D]: Object.keys(steps),
      [R]: ['booking', 'cleaning', 'deskTask', 'incident', 'block', 'assign'],
      [H]: ['cleaning', 'incident'], [M]: ['incident'], [V]: [],
    };
    for (const [uid, allowed] of Object.entries(expected)) {
      await as(s, uid);
      const got: string[] = [];
      for (const [name, changes] of Object.entries(steps)) {
        const result = await denied(s, async sp => { await apply(sp, hotel, changes); throw Object.assign(new Error('undo'), { code: 'OK' }); });
        if (result === 'OK') got.push(name); else expect([name, result]).toEqual([name, '42501']);
      }
      expect([uid, got]).toEqual([uid, allowed]);
      if (uid !== O) expect(await denied(s, sp => sp`update public.hotel_members set role='director' where user_id=${uid} and role<>'director' returning 1`.then(r => { if (r.length) return; throw Object.assign(new Error('no rows'), { code: 'NONE' }); }))).not.toBe('allowed');
    }
  }));

  it('deleting a task by management leaves its content in the history', async () => fixture(async (s, hotel) => {
    await as(s, D);
    await apply(s, hotel, [row('tasks', task.id, task, null)]);
    const [gone] = await s`select before, after, actor from public.audit_log where hotel_id=${hotel} and action='cleaning_deleted'`;
    expect([gone?.['before'], gone?.['after'], gone?.['actor']]).toEqual([task, null, D]);
  }));

  it('two technicians cannot both start the same incident', async () => {
    const setup = client(), a = client(), b = client(); let hotel = '';
    try {
      await setup.begin(async raw => {
        const s = raw as unknown as Sql; await admin(s);
        hotel = String((await s`insert into public.hotels(org_owner,key,name) values (${O},gen_random_uuid()::text,'Isolated technicians') returning id`)[0]?.['id']);
        await s`insert into public.hotel_rooms(hotel_id,number,floor,type,rate) values (${hotel},'101',1,'Doble',100)`;
        await s`insert into public.hotel_members(hotel_id,user_id,role,full_name) values (${hotel},${M},'maintenance','Luis'),(${hotel},${H},'maintenance','Luis')`;
        await as(s, M); await apply(s, hotel, report);
      });
      const run = (db: ReturnType<typeof client>, uid: string) => db.begin(async raw => { const s = raw as unknown as Sql; await as(s, uid); await apply(s, hotel, begin); });
      const results = await Promise.allSettled([run(a, M), run(b, H)]);
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(String((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason.code)).toBe('40001');
      expect(await setup`select 1 from public.audit_log where hotel_id=${hotel} and action='maintenance_start'`).toHaveLength(1);
    } finally { await Promise.all([setup.end(), a.end(), b.end()]); }
  });

  it('check-out is saved while a cleaning is running, keeping the cycle open', async () => fixture(async (s, hotel) => {
    await staff(s, hotel); await as(s, R);
    const stay = { id: 'R1', guestId: 'g1', room: '101', inDay: 5, outDay: 7, pax: 1, amount: 100, status: 'confirmed', stay: 'inhouse' };
    await apply(s, hotel, [row('guests', 'g1', null, { id: 'g1', name: 'Huésped' }), row('reservations', 'R1', null, stay)]);
    await as(s, H); await apply(s, hotel, [change(task, running), roomChange(dirty, { ...dirty, hk: 'cleaning' })]);
    await as(s, R); await apply(s, hotel, [row('reservations', 'R1', stay, { ...stay, stay: 'finished' })]);
    await as(s, H); await apply(s, hotel, [change(running, finished), roomChange({ ...dirty, hk: 'cleaning' }, { ...dirty, hk: 'inspect' })]);
  }));
  it('housekeeping cannot review any cycle; management cannot review its own verified start', async () => fixture(async (s, hotel) => {
    await as(s,D);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    await apply(s,hotel,[change(running,finished),roomChange({...dirty,hk:'cleaning'},{...dirty,hk:'inspect'})]);
    const approved={...finished,approvedBy:'Alias cambiado',approvedIso:'2026-12-25T09:25:00Z'};
    expect(await denied(s,sp=>apply(sp,hotel,[change(finished,approved),roomChange({...dirty,hk:'inspect'},{...dirty,hk:'clean'})]))).toBe('42501');
    await as(s,H);
    expect(await denied(s,sp=>apply(sp,hotel,[change(finished,approved),roomChange({...dirty,hk:'inspect'},{...dirty,hk:'clean'})]))).toBe('42501');
    await as(s,O);
    await apply(s,hotel,[change(finished,approved),roomChange({...dirty,hk:'inspect'},{...dirty,hk:'clean'})]);
    const audit=await s`select actor,after from public.audit_log where hotel_id=${hotel} and action='cleaning_approve'`;
    expect(audit[0]?.['actor']).toBe(O);
  }));

  it('free tasks validate assignment by hotel, active member, department and modules', async () => fixture(async (s, hotel) => {
    await admin(s);
    await s`update public.hotel_members set full_name='Ana',email='ana@example.invalid' where hotel_id=${hotel} and user_id=${H}`;
    const free={...task,id:'T-free',kind:'general',taskDate:'2026-12-25',deadline:'14:00',assigneeId:H};
    const insert=(after:object)=>[{entity:'tasks',id:'T-free',before:null,after}];
    await as(s,D);
    expect(await denied(s,sp=>apply(sp,hotel,insert({...free,assigneeId:'00000000-0000-4000-9000-000000000099'})))).toBe('42501');
    expect(await denied(s,sp=>apply(sp,hotel,insert({...free,dept:'mantenimiento'})))).toBe('42501');
    await admin(s); await s`update public.hotel_members set active=false where hotel_id=${hotel} and user_id=${H}`;
    await as(s,D); expect(await denied(s,sp=>apply(sp,hotel,insert(free)))).toBe('42501');
    await admin(s); await s`update public.hotel_members set active=true,modules=ARRAY['hotel'] where hotel_id=${hotel} and user_id=${H}`;
    await as(s,D); expect(await denied(s,sp=>apply(sp,hotel,insert(free)))).toBe('42501');
    await admin(s); await s`update public.hotel_members set modules=null where hotel_id=${hotel} and user_id=${H}`;
    await as(s,D); await apply(s,hotel,insert(free));
    await as(s,H);
    const started={...free,status:'en_proceso',startedAt:'10:00'};
    await apply(s,hotel,[{entity:'tasks',id:'T-free',before:free,after:started}]);
    await apply(s,hotel,[{entity:'tasks',id:'T-free',before:started,after:{...started,status:'completada',endedAt:'10:30'}}]);
    expect((await s`select data->>'hk' hk from public.hotel_room_operations where hotel_id=${hotel} and id='101'`)[0]?.['hk']).toBe('dirty');
  }));

  it('staff cannot assign free tasks to colleagues or submit a forged executor', async () => fixture(async (s, hotel) => {
    await admin(s); await s`update public.hotel_members set full_name='Otra' where hotel_id=${hotel} and user_id=${H2}`;
    await as(s,H);
    const free={...task,id:'T-self',kind:'general',taskDate:'2026-12-25',deadline:'14:00',assignee:'Otra',assigneeId:H2};
    expect(await denied(s,sp=>apply(sp,hotel,[{entity:'tasks',id:'T-self',before:null,after:free}]))).toBe('42501');
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,{...running,cleanedByUserId:H2}),roomChange(dirty,{...dirty,hk:'cleaning'})]))).toBe('42501');
  }));

  it('rollback restores the prior functions, policy and grants without deleting history', async () => {
    const db=client();
    try { await db.begin(async raw => {
      const s=raw as unknown as Sql;
      const history=await s`select count(*)::int n from public.audit_log`;
      await s.unsafe(readFileSync('docs/anon-table-privileges.draft.sql','utf8'));
      // Keep the test transaction in charge; the deliverable wraps an approved run in BEGIN/COMMIT.
      const rollback=readFileSync('docs/0024_pilot_review_rollback.draft.sql','utf8').replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'');
      await s.unsafe(rollback);
      expect(await s`select count(*)::int n from public.audit_log`).toEqual(history);
      expect((await s`select has_table_privilege('anon','public.hotels','SELECT') allowed`)[0]?.['allowed']).toBe(true);
      expect((await s`select pg_get_functiondef('public.suite_operational_guard()'::regprocedure) definition`)[0]?.['definition']).not.toContain('cleanedByUserId');
      expect(await s`select 1 from pg_trigger where tgname='task_identity_guard'`).toHaveLength(0);
      throw new Error('ROLLBACK_PHASE2');
    }); } catch(e) { if (!(e instanceof Error) || e.message!=='ROLLBACK_PHASE2') throw e; } finally { await db.end(); }
  });

});
