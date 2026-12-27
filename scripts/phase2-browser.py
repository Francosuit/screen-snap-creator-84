"""Isolated browser acceptance: synthetic auth transport, actual PostgreSQL migrations/RLS.
No Cloud request is forwarded. Local PostgreSQL is stopped even when a check fails.
Run: PGBIN=... python3 scripts/phase2-browser.py; artifacts are written under /tmp/browser.
"""
import asyncio, base64, json, os, re, subprocess, tempfile
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from playwright.async_api import async_playwright, expect

# Discard managed connection variables; every subprocess targets the disposable local cluster.
for key in ('PGHOST','PGPORT','PGUSER','PGPASSWORD','PGDATABASE','PGSSLMODE','SUPABASE_DB_URL'):
    os.environ.pop(key,None)
os.environ['PGSSLMODE']='disable'
ROOT=Path(os.environ.get('PHASE2_ROOT',str(Path(__file__).resolve().parent.parent)))
OUT=Path(tempfile.mkdtemp(prefix='phase2-',dir='/tmp/browser'))
BIN=Path(os.environ['PGBIN']); PORT='54420'; DB='suite_browser_test'
RUN=['runuser','-u','nobody','--'] if os.getuid()==0 else []
USER='nobody' if RUN else os.environ.get('USER','root')
WORK=Path(tempfile.mkdtemp(prefix='suite-browser-pg-',dir='/tmp'))
O='00000000-0000-4000-b000-000000000001'
H='00000000-0000-4000-b000-000000000002'
D='00000000-0000-4000-b000-000000000003'
HOTEL='00000000-0000-4000-b000-000000000004'
IDENTITIES={'cleaner':(H,'Ana Sintética'),'supervisor':(D,'Supervisora Sintética'),'admin':(O,'Administradora Sintética')}
ALLOWED={'profiles','company_worlds','hotels','hotel_rooms','hotel_floors','hotel_members','audit_log','hotel_tasks','hotel_room_operations','suite_subscriptions','suite_launch_admins'}
expect.set_options(timeout=15000)
def literal(x): return "'"+str(x).replace("'","''")+"'"
def sql(query,uid=None):
    prefix='BEGIN;'
    if uid: prefix+=f"SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub={literal(uid)}; SET LOCAL request.jwt.claims={literal(json.dumps({'sub':uid,'role':'authenticated'}))};"
    proc=subprocess.run([str(BIN/'psql'),'-X','-qAt','-h','127.0.0.1','-p',PORT,'-U',USER,'-d',DB,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],input=prefix+query+';COMMIT;',text=True,capture_output=True)
    if proc.returncode:
        code=re.search(r'ERROR:\s+([0-9A-Z]{5}):',proc.stderr)
        raise RuntimeError((code.group(1) if code else 'SQL_ERROR')+': isolated SQL rejected')
    lines=[x for x in proc.stdout.splitlines() if x.strip()]
    return json.loads(lines[-1]) if lines and lines[-1] else None

def setup():
    if RUN: subprocess.run(['chown','nobody',str(WORK)],check=True)
    subprocess.run(RUN+[str(BIN/'initdb'),'-D',str(WORK/'pg'),'-A','trust','--no-locale','--encoding=UTF8'],check=True,stdout=subprocess.DEVNULL)
    subprocess.run(RUN+[str(BIN/'pg_ctl'),'-D',str(WORK/'pg'),'-l',str(WORK/'server.log'),'-o',f'-p {PORT} -h 127.0.0.1 -k {WORK}','start'],check=True,stdout=subprocess.DEVNULL)
    subprocess.run([str(BIN/'createdb'),'-h','127.0.0.1','-p',PORT,'-U',USER,DB],check=True)
    source=(ROOT/'src/test/launch-flow.integration.test.ts').read_text()
    platform=re.search(r'const platform = `([\s\S]*?)`;',source).group(1)
    scripts=[platform]+[p.read_text().replace('--> statement-breakpoint','') for p in sorted((ROOT/'drizzle/migrations').glob('*.sql'))]
    scripts += [(ROOT/'docs/0024_housekeeping_integrity.draft.sql').read_text(),(ROOT/'docs/housekeeping-task-create.draft.sql').read_text()]
    proc=subprocess.run([str(BIN/'psql'),'-X','-q','-h','127.0.0.1','-p',PORT,'-U',USER,'-d',DB,'-v','ON_ERROR_STOP=1'],input='\n'.join(scripts),text=True,capture_output=True)
    (OUT/'setup.log').write_text(proc.stderr)
    if proc.returncode: raise RuntimeError('Local migration setup failed')
    task={'id':'T-browser','room':'101','title':'Limpieza aislada','comments':'Solo prueba','priority':'media','day':0,'assignee':'Ana Sintética','dept':'housekeeping','status':'pendiente','kind':'limpieza'}
    sql(f"""INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
      ({literal(O)},'admin@example.invalid','{{"display_name":"Administradora Sintética"}}'),
      ({literal(H)},'cleaner@example.invalid','{{"display_name":"Ana Sintética"}}'),
      ({literal(D)},'supervisor@example.invalid','{{"display_name":"Supervisora Sintética"}}');
      INSERT INTO public.hotels(id,org_owner,key,name,timezone) VALUES ({literal(HOTEL)},{literal(O)},'browser-fixture','Hotel aislado','Europe/Madrid');
      INSERT INTO public.hotel_rooms(hotel_id,number,floor,type,rate) VALUES ({literal(HOTEL)},'101',1,'Doble',100),({literal(HOTEL)},'102',1,'Doble',100);
      INSERT INTO public.hotel_members(hotel_id,user_id,role) VALUES ({literal(HOTEL)},{literal(H)},'housekeeping'),({literal(HOTEL)},{literal(D)},'director');
      UPDATE public.hotel_room_operations SET data=jsonb_build_object('number',id,'hk','dirty','oos',false) WHERE hotel_id={literal(HOTEL)};
      INSERT INTO public.hotel_tasks(hotel_id,id,data) VALUES ({literal(HOTEL)},'T-browser',{literal(json.dumps(task))}::jsonb);
      SELECT 'null'::jsonb""")

class Transport:
    def __init__(self,identity):
        self.identity=identity; self.uid,self.name=IDENTITIES[identity]; self.reject=False; self.pending=None; self.release=None
        enc=lambda x:base64.urlsafe_b64encode(json.dumps(x).encode()).decode().rstrip('=')
        self.token=enc({'alg':'none'})+'.'+enc({'sub':self.uid,'exp':4102444800,'role':'authenticated'})+'.synthetic'
        self.user={'id':self.uid,'email':identity+'@example.invalid','aud':'authenticated','role':'authenticated','app_metadata':{'provider':'email'},'user_metadata':{},'created_at':'2026-12-27T00:00:00Z'}
    async def handle(self,route):
        req=route.request; u=urlparse(req.url); path=u.path; query=parse_qs(u.query)
        if '/auth/v1/' in path:
            if path.endswith('/token'):
                payload=req.post_data_json
                if payload.get('email')!=self.user['email'] or payload.get('password')!='Synthetic-test-27!':
                    return await route.fulfill(status=400,json={'msg':'Invalid synthetic credentials'})
                return await route.fulfill(json={'access_token':self.token,'refresh_token':'synthetic-refresh','expires_in':3600,'token_type':'bearer','user':self.user})
            if path.endswith('/user'): return await route.fulfill(json=self.user)
            return await route.fulfill(json={})
        if '/rest/v1/' in path:
            # No request, credential or fixture is forwarded to Cloud.
            name=path.split('/rest/v1/')[1]
            try:
                payload=req.post_data_json if req.post_data else {}
                if name=='rpc/suite_load_operations': result=sql(f"SELECT public.suite_load_operations({literal(payload['_hotel'])}::uuid)",self.uid)
                elif name=='rpc/suite_apply_operations':
                    if self.pending:
                        self.pending.set(); await self.release.wait(); self.pending=None
                    if self.reject:
                        self.reject=False; return await route.abort('internetdisconnected')
                    sql(f"SELECT public.suite_apply_operations({literal(payload['_hotel'])}::uuid,{literal(json.dumps(payload['_changes']))}::jsonb); SELECT 'null'::jsonb",self.uid); result=None
                elif name in ALLOWED:
                    if req.method in ('POST','PATCH','DELETE'):
                        # Only the existing owner's world autosave is supported; SQL still runs as caller.
                        if name!='company_worlds' or req.method!='POST': raise RuntimeError('unsupported isolated write')
                        sql(f"INSERT INTO public.company_worlds(owner_id,name,state) VALUES ({literal(self.uid)},{literal(payload['name'])},{literal(json.dumps(payload['state']))}::jsonb) ON CONFLICT(owner_id) DO UPDATE SET state=excluded.state; SELECT 'null'::jsonb",self.uid); result=None
                    else:
                        clauses=[]
                        for k,values in query.items():
                            if k in ('select','order','limit','offset'): continue
                            if not re.fullmatch(r'[a-z_]+(?:->>[a-z_]+)?',k): raise RuntimeError('unsupported filter')
                            col=k.split('->>')[0]; expr='"'+col+'"'
                            if '->>' in k: expr+='->>'+literal(k.split('->>')[1])
                            for value in values:
                                if not value.startswith('eq.'): raise RuntimeError('unsupported filter operation')
                                clauses.append(expr+'='+literal(value[3:]))
                        where=' WHERE '+' AND '.join(clauses) if clauses else ''
                        order=' ORDER BY id DESC' if name=='audit_log' else ''
                        limit=int(query.get('limit',['1000'])[0]); limit=min(limit,1000)
                        result=sql(f"SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.{name}{where}{order} LIMIT {limit}) t",self.uid)
                        if 'vnd.pgrst.object' in req.headers.get('accept',''): result=result[0] if result else None
                else: raise RuntimeError('unsupported isolated endpoint '+name)
                return await route.fulfill(status=200,json=result)
            except RuntimeError as e:
                print('ISOLATED REQUEST ERROR:',name,str(e))
                return await route.fulfill(status=403,json={'code':str(e).split(':')[0],'message':str(e)})
        if u.hostname not in ('localhost','127.0.0.1') and req.resource_type not in ('image','font','stylesheet'):
            return await route.abort('blockedbyclient')
        return await route.continue_()

async def login(browser,identity):
    context=await browser.new_context(viewport={'width':1280,'height':1800}); transport=Transport(identity)
    await context.route('**/*',transport.handle)
    page=await context.new_page()
    page.on('pageerror',lambda e: print('PAGEERROR:',e))
    await page.goto('http://localhost:8080/login',wait_until='domcontentloaded')
    await page.get_by_role('button',name='Iniciar sesión',exact=True).click()
    await page.get_by_text('Email',exact=True).locator('..').get_by_role('textbox').fill(identity+'@example.invalid')
    await page.get_by_text('Contraseña',exact=True).locator('..').locator('input').fill('Synthetic-test-27!')
    await page.get_by_role('button',name='Entrar',exact=True).click()
    await expect(page.get_by_role('link',name='Tareas',exact=True).filter(visible=True)).to_be_visible()
    print('LOGIN OK:',identity)
    return context,page,transport

async def go_room(page,number):
    await page.goto('http://localhost:8080/hotel?room='+number,wait_until='domcontentloaded')
    await expect(page.get_by_role('button',name='Abrir ficha',exact=True)).to_be_visible()

async def history(page,event):
    await page.get_by_role('button',name='Abrir ficha',exact=True).click()
    section=page.get_by_role('region',name='Historial de limpieza',exact=True)
    await expect(section.get_by_text(event+' · 101',exact=True)).to_be_visible()
    await page.screenshot(path=str(OUT/(event.replace(' ','_')+'.png')))
    await page.get_by_role('button',name='Close',exact=True).click()

async def main():
    page=None
    try:
      setup()
      async with async_playwright() as p:
        browser=await p.chromium.launch(headless=True)
        ctx,page,t=await login(browser,'cleaner')
        await go_room(page,'101')
        # Disconnect before the write reaches SQL: UI must roll back and permit retry.
        t.reject=True
        await page.get_by_role('button',name='Iniciar limpieza',exact=True).click()
        await expect(page.get_by_text('No se guardó la operación',exact=True)).to_be_visible()
        await expect(page.get_by_role('button',name='Iniciar limpieza',exact=True)).to_be_enabled()
        print('NETWORK START ROLLBACK OK')
        # Hold the real SQL write to exercise pending buttons, then release it.
        t.pending=asyncio.Event(); t.release=asyncio.Event()
        await page.get_by_role('button',name='Iniciar limpieza',exact=True).click()
        await t.pending.wait()
        await expect(page.get_by_text('Guardando limpieza… espera la confirmación.',exact=True)).to_be_visible()
        await expect(page.get_by_role('button',name='Terminar limpieza',exact=True)).to_be_disabled()
        t.release.set()
        await expect(page.get_by_role('button',name='Terminar limpieza',exact=True)).to_be_enabled()
        await page.reload(wait_until='domcontentloaded')
        await expect(page.get_by_role('button',name='Terminar limpieza',exact=True)).to_be_enabled()
        await history(page,'Limpieza iniciada')
        print('START RELOAD HISTORY OK')
        t.reject=True
        await page.get_by_role('button',name='Terminar limpieza',exact=True).click()
        await expect(page.get_by_role('button',name='Terminar limpieza',exact=True)).to_be_enabled()
        await expect(page.get_by_text('No se guardó la operación',exact=True)).to_be_visible()
        await page.get_by_role('button',name='Terminar limpieza',exact=True).click()
        await expect(page.get_by_role('button',name='Aprobar',exact=True)).to_be_enabled()
        await page.reload(wait_until='domcontentloaded')
        await expect(page.get_by_text('A revisar',exact=True)).to_be_visible()
        await history(page,'Limpieza finalizada')
        print('FINISH RETRY RELOAD HISTORY OK')
        # No existing task in room 102: actual housekeeping INSERT policy is exercised.
        await go_room(page,'102')
        await page.get_by_role('button',name='Iniciar limpieza',exact=True).click()
        await expect(page.get_by_role('button',name='Terminar limpieza',exact=True)).to_be_enabled()
        await page.reload(wait_until='domcontentloaded')
        await expect(page.get_by_role('button',name='Terminar limpieza',exact=True)).to_be_enabled()
        print('HOUSEKEEPING TASK CREATION OK')
        await ctx.close()
        ctx,page,t=await login(browser,'supervisor'); await go_room(page,'101')
        await expect(page.get_by_text('A revisar',exact=True)).to_be_visible()
        await history(page,'Limpieza finalizada')
        await page.get_by_role('button',name='Aprobar',exact=True).click()
        await expect(page.get_by_role('button',name='Marcar sucia',exact=True)).to_be_enabled()
        await page.reload(wait_until='domcontentloaded')
        await history(page,'Limpieza aprobada')
        print('SUPERVISOR APPROVAL OK'); await ctx.close()
        ctx,page,t=await login(browser,'admin'); await go_room(page,'101')
        await history(page,'Limpieza aprobada'); print('ADMIN HISTORY OK')
        await ctx.close(); await browser.close()
        events=sql(f"SELECT coalesce(jsonb_agg(jsonb_build_object('action',action,'actor',actor)),'[]'::jsonb) FROM public.audit_log WHERE hotel_id={literal(HOTEL)} AND entity_key='T-browser'")
        assert [e['action'] for e in events].count('cleaning_finish')==1
        assert [e['action'] for e in events].count('cleaning_start')==1
        (OUT/'result.json').write_text(json.dumps({'status':'passed','scope':'synthetic auth; real local PostgreSQL RLS and operations','events':events},indent=2))
        print('BROWSER ACCEPTANCE PASSED:',OUT)
    except Exception:
        if page and not page.is_closed():
            print('FAILED at',page.url); print(await page.locator('body').aria_snapshot()); await page.screenshot(path=str(OUT/'failure.png'))
        raise
    finally:
        subprocess.run(RUN+[str(BIN/'pg_ctl'),'-D',str(WORK/'pg'),'-m','immediate','stop'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

if __name__=='__main__': asyncio.run(main())
