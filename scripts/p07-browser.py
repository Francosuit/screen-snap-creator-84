"""P0.7-A browser acceptance; synthetic auth, disposable PostgreSQL, no Cloud traffic."""
import asyncio, importlib.util, json, os, subprocess, sys
from pathlib import Path
from playwright.async_api import async_playwright, expect
sys.dont_write_bytecode=True
ROOT=Path(os.environ.get('PHASE2_ROOT',str(Path(__file__).resolve().parent.parent)))
spec=importlib.util.spec_from_file_location('p07_transport',ROOT/'scripts/phase2-browser.py')
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
f.ALLOWED.add('hotel_tariff_plans')
class Transport(f.Transport):
    reject_tariff=False
    async def handle(self,route):
        if '/rest/v1/hotel_tariff_plans?' in route.request.url and route.request.method=='GET':
            query=f.parse_qs(f.urlparse(route.request.url).query)
            conditions=[]
            for k in ('hotel_id','id'):
                for v in query.get(k,[]):
                    op,val=v.split('.',1)
                    if op not in ('eq','gt'):raise RuntimeError('Unsupported tariff filter')
                    conditions.append(k+('>' if op=='gt' else '=')+f.literal(val))
            result=f.sql("SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM (SELECT * FROM public.hotel_tariff_plans WHERE "+' AND '.join(conditions)+" ORDER BY id LIMIT 100) t",self.uid)
            if 'vnd.pgrst.object' in route.request.headers.get('accept',''):result=result[0] if result else None
            return await route.fulfill(status=200,json=result)
        if '/rest/v1/rpc/suite_save_tariff' in route.request.url:
            if self.reject_tariff:
                self.reject_tariff=False
                return await route.abort('internetdisconnected')
            p=route.request.post_data_json
            try:
                result=f.sql(f"SELECT public.suite_save_tariff({f.literal(p['_hotel'])}::uuid,{f.literal(p['_id'])},{int(p['_expected'])},{f.literal(json.dumps(p['_data']))}::jsonb)",self.uid)
                return await route.fulfill(status=200,json=result)
            except RuntimeError as e:
                return await route.fulfill(status=409,json={'code':str(e).split(':')[0],'message':str(e)})
        return await super().handle(route)
f.Transport=Transport
async def main():
    page=None;errors=[]
    try:
        f.setup()
        f.sql((ROOT/'docs/0026_p06_transfers.draft.sql').read_text()+';'+(ROOT/'docs/0027_p07_tariffs.draft.sql').read_text()+"; UPDATE public.hotel_rooms SET capacity=2; SELECT 'null'::jsonb")
        async with async_playwright() as p:
            browser=await p.chromium.launch(headless=True)
            try:
                ctx,page,transport=await f.login(browser,'admin')
                page.on('pageerror',lambda e:errors.append(str(e)))
                await page.goto('http://localhost:8080/control',wait_until='domcontentloaded')
                await expect(page.get_by_role('button',name='Nuevo plan tarifario',exact=True)).to_be_visible()
                await page.get_by_role('button',name='Nuevo plan tarifario',exact=True).click()
                await page.get_by_label('Nombre del plan',exact=True).fill('Plan P07 sintético')
                await page.get_by_label('Plan precio',exact=True).fill('125.50')
                await page.get_by_label('Vigencia desde',exact=True).fill('2027-01-01')
                await page.get_by_label('Vigencia hasta',exact=True).fill('2027-02-01')
                await page.get_by_role('button',name='Añadir temporada',exact=True).click()
                await page.get_by_label('Temporada 1 desde',exact=True).fill('2027-01-01')
                await page.get_by_label('Temporada 1 hasta',exact=True).fill('2027-01-03')
                await page.get_by_label('Temporada 1 prioridad',exact=True).fill('3')
                await page.get_by_label('Temporada 1 precio',exact=True).fill('150')
                transport.reject_tariff=True
                await page.get_by_role('button',name='Guardar tarifas',exact=True).click()
                await expect(page.get_by_role('alert').filter(has_text='No se guardaron las tarifas.')).to_be_visible()
                await expect(page.get_by_label('Nombre del plan',exact=True)).to_have_value('Plan P07 sintético')
                assert f.sql('SELECT to_jsonb(count(*)) FROM public.hotel_tariff_plans')==0
                print('TARIFF REJECTED SAVE PRESERVES FORM AND DATABASE OK')
                await page.get_by_role('button',name='Guardar tarifas',exact=True).click()
                await expect(page.get_by_text('Tarifas guardadas · versión 1',exact=True)).to_be_visible()
                stored=f.sql('SELECT to_jsonb(t) FROM public.hotel_tariff_plans t')
                assert stored['data']['rules'][0]['priority']==3 and stored['data']['validTo']=='2027-02-01'
                await page.reload(wait_until='domcontentloaded')
                await page.get_by_role('button',name='Plan P07 sintético',exact=True).click()
                await expect(page.get_by_label('Plan precio',exact=True)).to_have_value('125.5')
                await expect(page.get_by_label('Temporada 1 prioridad',exact=True)).to_have_value('3')
                print('TARIFF SAVE RETRY RELOAD VALIDITY PRIORITY OK')
                await page.get_by_label('Plan de cotización',exact=True).select_option(stored['id'])
                await page.get_by_label('Habitación de cotización',exact=True).select_option('102')
                await page.get_by_label('Entrada de cotización',exact=True).fill('2027-01-01')
                await page.get_by_label('Salida de cotización',exact=True).fill('2027-01-04')
                await page.get_by_role('button',name='Calcular cotización',exact=True).click()
                await expect(page.get_by_text('Total: 425,5 € · versión 1',exact=True)).to_be_visible()
                await page.screenshot(path=str(f.OUT/'p07-quote.png'))
                print('PERSISTED PMS QUOTE 425.50 EUR OK')
                await page.get_by_label('Temporada 1 venta cerrada',exact=True).check()
                await page.get_by_role('button',name='Guardar tarifas',exact=True).click()
                await expect(page.get_by_text('Tarifas guardadas · versión 2',exact=True)).to_be_visible()
                await page.reload(wait_until='domcontentloaded')
                await page.get_by_role('button',name='Plan P07 sintético',exact=True).click()
                await expect(page.get_by_label('Temporada 1 venta cerrada',exact=True)).to_be_checked()
                await page.get_by_label('Plan de cotización',exact=True).select_option(stored['id'])
                await page.get_by_label('Habitación de cotización',exact=True).select_option('102')
                await page.get_by_label('Entrada de cotización',exact=True).fill('2027-01-01')
                await page.get_by_label('Salida de cotización',exact=True).fill('2027-01-04')
                await page.get_by_role('button',name='Calcular cotización',exact=True).click()
                await expect(page.get_by_text('Venta cerrada para alguna noche.',exact=True)).to_be_visible()
                await page.screenshot(path=str(f.OUT/'p07-closed.png'))
                assert f.sql("SELECT data->'amount' FROM public.hotel_reservations WHERE id='R-economic'")==240
                print('PERSISTED CLOSURE REJECTS QUOTE HISTORICAL AMOUNT UNCHANGED OK')
                if errors:raise AssertionError(errors)
                await ctx.close()
            except Exception:
                if page and not page.is_closed():
                    print(await page.locator('body').aria_snapshot())
                    await page.screenshot(path=str(f.OUT/'failure.png'))
                raise
            finally:await browser.close()
    except Exception:
        if page and not page.is_closed():
            print(await page.locator('body').aria_snapshot())
            await page.screenshot(path=str(f.OUT/'failure.png'))
        raise
    finally:
        subprocess.run(f.RUN+[str(f.BIN/'pg_ctl'),'-D',str(f.WORK/'pg'),'-m','immediate','stop'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        print('BROWSER EVIDENCE:',f.OUT)
asyncio.run(main())
