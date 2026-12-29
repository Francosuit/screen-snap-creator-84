"""P0.6: UI + disposable PostgreSQL; all Cloud traffic intercepted, no real accounts."""
import asyncio, importlib.util, json, os, subprocess, sys
sys.dont_write_bytecode = True
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from playwright.async_api import async_playwright, expect
ROOT=Path(os.environ.get('PHASE2_ROOT',str(Path(__file__).resolve().parent.parent)))
spec=importlib.util.spec_from_file_location('p06_transport',ROOT/'scripts/phase2-browser.py')
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
class P06Transport(f.Transport):
    reject_world=False
    async def handle(self,route):
        if self.reject_world and route.request.method=='POST' and '/rest/v1/company_worlds' in route.request.url:
            self.reject_world=False
            return await route.abort('internetdisconnected')
        if route.request.method=='PATCH' and '/rest/v1/hotels?' in route.request.url:
            query=f.parse_qs(f.urlparse(route.request.url).query)
            hotel=query.get('id',[''])[0].removeprefix('eq.')
            payload=route.request.post_data_json
            if set(payload)!={'timezone'}: raise RuntimeError('Only existing timezone update allowed')
            result=f.sql(f"UPDATE public.hotels SET timezone={f.literal(payload['timezone'])} WHERE id={f.literal(hotel)}; SELECT jsonb_build_object('id',id,'timezone',timezone) FROM public.hotels WHERE id={f.literal(hotel)}",self.uid)
            return await route.fulfill(status=200,json=result)
        return await super().handle(route)
f.Transport=P06Transport
async def main():
    page=None
    try:
        f.setup()
        f.sql((ROOT/'docs/0026_p06_transfers.draft.sql').read_text()+"; SELECT 'null'::jsonb")
        today=datetime.now(ZoneInfo('Europe/Madrid')).date();day=(today-datetime(2026,11,10).date()).days
        a={'id':'R-economic','guestId':'g-economic','room':'101','inDay':day-2,'outDay':day+3,'createdDay':day-3,'eta':'15:00','pax':2,'channel':'Recepción','amount':501.50,'status':'confirmed','stay':'inhouse','notes':'','checkInDate':str(today-timedelta(days=2)),'checkOutDate':str(today+timedelta(days=3))}
        f.sql(f"UPDATE public.hotel_reservations SET data={f.literal(json.dumps(a))}::jsonb WHERE hotel_id={f.literal(f.HOTEL)} AND id='R-economic'; UPDATE public.hotel_room_operations SET data=jsonb_set(data,'{{hk}}','\"clean\"') WHERE hotel_id={f.literal(f.HOTEL)}; SELECT 'null'::jsonb")
        async with async_playwright() as p:
            browser=await p.chromium.launch(headless=True)
            try:
                ctx,page,transport=await f.login(browser,'reception')
                await page.goto('http://localhost:8080/reservas',wait_until='domcontentloaded')
                await expect(page.get_by_role('button',name='Nueva reserva',exact=True)).to_be_visible()
                await page.get_by_role('tab',name='Lista',exact=True).click()
                await page.get_by_role('row').filter(has_text='Huésped Económico Sintético').click()
                await page.get_by_role('button',name='Editar reserva',exact=True).click()
                edit=page.get_by_role('dialog',name='Editar reserva R-economic',exact=True)
                await expect(edit).to_be_visible()
                await edit.get_by_role('combobox',name='Habitación',exact=True).click()
                await page.get_by_role('option',name='Hab. 102 · Doble',exact=True).click()
                await edit.get_by_label('Motivo del traslado').fill('Ruido sintético P06')
                transport.reject=True
                await edit.get_by_role('button',name='Guardar cambios',exact=True).click()
                await expect(edit.get_by_role('alert')).to_have_text('No se guardó la reserva. Puedes reintentar sin perder los campos.')
                await expect(edit.get_by_label('Motivo del traslado')).to_have_value('Ruido sintético P06')
                saved=f.sql(f"SELECT data FROM public.hotel_reservations WHERE hotel_id={f.literal(f.HOTEL)} AND id='R-economic'")
                assert saved['room']=='101' and 'transfers' not in saved
                await page.screenshot(path=str(f.OUT/'p06-transfer-rejected.png'))
                print('TRANSFER FAILURE PRESERVES FORM AND DATABASE OK')
                await edit.get_by_role('button',name='Guardar cambios',exact=True).click()
                await expect(edit).not_to_be_visible()
                await page.reload(wait_until='domcontentloaded')
                await page.get_by_role('tab',name='Lista',exact=True).click()
                await page.get_by_role('row').filter(has_text='Huésped Económico Sintético').click()
                await expect(page.get_by_text('Ruido sintético P06',exact=False).filter(visible=True).filter(has_text='Traslado')).to_be_visible()
                saved=f.sql(f"SELECT data FROM public.hotel_reservations WHERE hotel_id={f.literal(f.HOTEL)} AND id='R-economic'")
                assert saved['room']=='102' and saved['amount']==501.50 and saved['inDay']==day-2 and len(saved['transfers'])==1
                assert saved['transfers'][0]['userId']==f.R
                hotel_time=datetime.fromisoformat(saved['transfers'][0]['at'].replace('Z','+00:00')).astimezone(ZoneInfo('Europe/Madrid')).strftime('%H:%M:%S')
                await expect(page.get_by_text('Traslado 101 → 102',exact=False).filter(has_text='Ruido sintético P06')).to_contain_text(hotel_time)
                rooms=f.sql(f"SELECT jsonb_agg(data ORDER BY id) FROM public.hotel_room_operations WHERE hotel_id={f.literal(f.HOTEL)}")
                assert rooms[0]['hk']=='dirty' and rooms[1]['hk']=='clean'
                intervals=f.sql(f"SELECT jsonb_agg(t) FROM public.suite_room_intervals({f.literal(json.dumps(saved))}::jsonb) t")
                assert intervals==[{'room':'101','from_day':day-2,'to_day':day},{'room':'102','from_day':day,'to_day':day+3}]
                await page.get_by_role('dialog',name='Huésped Económico Sintético',exact=True).screenshot(path=str(f.OUT/'p06-transfer-reloaded.png'))
                print('TRANSFER RETRY RELOAD HISTORY PRICE AND OCCUPANCY OK')
                await ctx.close()
                ctx,page,transport=await f.login(browser,'admin')
                await page.goto('http://localhost:8080/crear-hotel',wait_until='domcontentloaded')
                await expect(page.get_by_role('heading',name='Vamos a construir tu hotel',exact=True)).to_be_visible()
                await page.get_by_text('Nombre del hotel',exact=True).locator('..').get_by_role('textbox').fill('Hotel P06 Sintético')
                await page.get_by_text('Ciudad',exact=True).locator('..').get_by_role('textbox').fill('Madrid')
                await page.get_by_text('Dirección',exact=True).locator('..').get_by_role('textbox').fill('Dirección sintética')
                await page.get_by_role('button',name='Continuar',exact=True).click()
                await page.get_by_text('¿Cuántas plantas con habitaciones tiene tu hotel?',exact=True).locator('..').get_by_role('spinbutton').fill('1')
                await page.get_by_role('button',name='Continuar',exact=True).click()
                await page.get_by_text('Habitaciones por planta',exact=True).locator('..').get_by_role('spinbutton').fill('2')
                await page.get_by_role('button',name='Continuar',exact=True).click()
                await page.get_by_role('button',name='Continuar',exact=True).click()
                transport.reject_world=True
                await page.get_by_role('button',name='Construir mi hotel digital',exact=True).click()
                await expect(page.get_by_role('alert').filter(has_text='No se confirmó el alta.')).to_be_visible()
                await expect(page.get_by_role('heading',name='Vamos a construir tu hotel',exact=True)).to_be_visible()
                assert f.sql("SELECT to_jsonb(count(*)) FROM public.hotels WHERE name='Hotel P06 Sintético'")==0
                await page.screenshot(path=str(f.OUT/'p06-hotel-rejected.png'))
                print('ONBOARDING FAILURE DOES NOT NAVIGATE OR CREATE PHANTOM HOTEL OK')
                await page.get_by_role('button',name='Construir mi hotel digital',exact=True).click()
                await expect(page.get_by_role('heading',name='Vamos a construir tu hotel',exact=True)).not_to_be_visible()
                await expect(page.get_by_role('button',name='Hotel P06 Sintético',exact=True)).to_be_visible()
                assert page.url.endswith('/hotel')
                new=f.sql("SELECT to_jsonb(t) FROM public.hotels t WHERE name='Hotel P06 Sintético'")
                assert new['org_owner']==f.O
                assert f.sql(f"SELECT to_jsonb(count(*)) FROM public.hotel_rooms WHERE hotel_id={f.literal(new['id'])}")==2
                assert f.sql(f"SELECT to_jsonb(count(*)) FROM public.hotels WHERE name='Hotel P06 Sintético'",f.R)==0
                await page.reload(wait_until='domcontentloaded')
                await expect(page.get_by_role('button',name='Hotel P06 Sintético',exact=True)).to_be_visible()
                await page.screenshot(path=str(f.OUT/'p06-hotel-reloaded.png'))
                print('ONBOARDING RETRY CONFIRMED RELOAD AND HOTEL ISOLATION OK')
                await ctx.close()
            except Exception:
                print('FAILED at',page.url if page else 'setup')
                if page:
                    print(await page.locator('body').aria_snapshot())
                    await page.screenshot(path=str(f.OUT/'p06-failure.png'))
                raise
            finally: await browser.close()
    finally:
        subprocess.run(f.RUN+[str(f.BIN/'pg_ctl'),'-D',str(f.WORK/'pg'),'-m','immediate','stop'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        print('Evidence:',f.OUT)
asyncio.run(main())
