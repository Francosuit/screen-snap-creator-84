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
      await s`insert into public.hotel_members(hotel_id,user_id,role) values (${id},${H},'housekeeping'),(${id},${H2},'housekeeping'),(${id},${D},'director')`;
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
    await apply(s,hotel,[change(task,running)]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,running)]))).toBe('40001');
    await as(s,H2);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,{...running,cleanedBy:'Beto'})]))).toBe('40001');
    await as(s,H);
    await apply(s,hotel,[change(running,finished)]);
    expect(await denied(s,sp=>apply(sp,hotel,[change(running,finished)]))).toBe('40001');
  }));

  it('rolls back the whole batch on a denied room change and permits a clean retry', async () => fixture(async(s,hotel)=> {
    await as(s,H);
    expect(await denied(s,sp=>apply(sp,hotel,[change(task,running),roomChange(dirty,{...dirty,oos:true})]))).toBe('42501');
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(task);
    await apply(s,hotel,[change(task,running),roomChange(dirty,{...dirty,hk:'cleaning'})]);
    expect((await s`select data from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['data']).toEqual(running);
  }));

  it('narrow draft lets housekeeping create only its department, keeps updates restricted and forbids deletion', async () => fixture(async(s,hotel)=> {
    await s.unsafe(readFileSync('docs/housekeeping-task-create.draft.sql','utf8'));
    await as(s,H);
    const created = {...task,id:'T-created'};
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
    await apply(s,hotel,[change(task,running)]);
    await apply(s,hotel,[change(running,finished)]);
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
    await apply(s,hotel,[change(task,running)]);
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
        await s`insert into public.hotel_tasks(hotel_id,id,data) values (${hotel},${task.id},${s.json(task)})`;
      });
      const start = async(uid:string,name:string) => {
        const employee = client();
        try { await employee.begin(async s => {
          await as(s as unknown as Sql,uid);
          await apply(s as unknown as Sql,hotel,[change(task,{...running,cleanedBy:name})]);
        }); return 'committed'; }
        catch(e) { return String((e as {code?:string}).code); }
        finally { await employee.end(); }
      };
      expect((await Promise.all([start(H,'Ana'),start(H2,'Beto')])).sort()).toEqual(['40001','committed']);
      expect(Number((await db`select version from public.hotel_tasks where hotel_id=${hotel}`)[0]?.['version'])).toBe(2);
    } finally { await db.end(); }
  });
});
