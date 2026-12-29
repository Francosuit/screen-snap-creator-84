"""P0.5 functional browser regressions: synthetic identities, disposable PostgreSQL, no Cloud writes."""
import asyncio, importlib.util, json, os, subprocess, sys
sys.dont_write_bytecode = True
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
from playwright.async_api import async_playwright, expect
ROOT = Path(os.environ.get('PHASE2_ROOT', str(Path(__file__).resolve().parent.parent)))
spec = importlib.util.spec_from_file_location('p05_transport', ROOT / 'scripts/phase2-browser.py')
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)

async def main():
    page = None
    try:
        f.setup()
        today = datetime.now(ZoneInfo('Europe/Madrid')).date()
        epoch = datetime(2026, 11, 10).date()
        offset = (today - epoch).days
        f.sql(f"UPDATE public.hotel_rooms SET capacity=2, rate=100.50 WHERE hotel_id={f.literal(f.HOTEL)}; SELECT 'null'::jsonb")
        r = {'id':'R-economic','guestId':'g-economic','room':'101','inDay':offset,'outDay':offset+3,'eta':'15:00','pax':2,'channel':'Recepción','amount':301.50,'status':'confirmed','stay':'none','notes':'','createdDay':offset,'checkInDate':str(today),'checkOutDate':str(today+timedelta(days=3))}
        f.sql(f"UPDATE public.hotel_reservations SET data={f.literal(json.dumps(r))}::jsonb WHERE hotel_id={f.literal(f.HOTEL)} AND id='R-economic'; SELECT 'null'::jsonb")
        async with async_playwright() as p:
            try:
                browser = await p.chromium.launch(headless=True)
                ctx,page,transport = await f.login(browser, 'reception')
                await page.goto('http://localhost:8080/reservas',wait_until='domcontentloaded')
                await expect(page.get_by_role('button',name='Nueva reserva',exact=True)).to_be_visible()
                await page.get_by_role('button',name='Nueva reserva',exact=True).click()
                dialog = page.get_by_role('dialog',name='Nueva reserva manual',exact=True)
                await expect(dialog).to_be_visible()
                await dialog.get_by_role('textbox',name='Nombre del huésped',exact=True).fill('Capacidad Sintética P05')
                await dialog.get_by_role('combobox').filter(has_text='Hab. 101').click()
                await page.get_by_role('option',name='Hab. 102 · Doble',exact=True).click()
                await dialog.get_by_label('Huéspedes',exact=True).fill('3')
                await dialog.get_by_role('button',name='Crear reserva',exact=True).click()
                await expect(dialog.get_by_role('alert')).to_have_text('No se guardó la reserva. Puedes reintentar sin perder los campos.')
                await expect(dialog.get_by_role('textbox',name='Nombre del huésped',exact=True)).to_have_value('Capacidad Sintética P05')
                assert f.sql(f"SELECT to_jsonb(count(*)) FROM public.hotel_guests WHERE hotel_id={f.literal(f.HOTEL)} AND data->>'name'='Capacidad Sintética P05'") == 0
                await page.screenshot(path=str(f.OUT/'p05-capacity-rejected.png'))
                print('CAPACITY REJECTED WITHOUT PARTIAL GUEST/BOOKING OK')
                await dialog.get_by_label('Huéspedes',exact=True).fill('2')
                await dialog.get_by_role('button',name='Crear reserva',exact=True).click()
                await expect(dialog).not_to_be_visible()
                await page.reload(wait_until='domcontentloaded')
                await page.get_by_role('tab',name='Lista',exact=True).click()
                await expect(page.get_by_role('row').filter(has_text='Capacidad Sintética P05')).to_be_visible()
                await expect(page.get_by_role('row').filter(has_text='Capacidad Sintética P05').get_by_text('100,5 €',exact=True)).to_be_visible()
                saved=f.sql(f"SELECT data FROM public.hotel_reservations WHERE hotel_id={f.literal(f.HOTEL)} AND data->>'room'='102'")
                assert saved['pax']==2 and saved['amount']==100.50
                print('CAPACITY RETRY COMMITTED AND RELOADED OK')
                await page.get_by_role('row').filter(has_text='Huésped Económico Sintético').click()
                await page.get_by_role('button',name='Editar reserva',exact=True).click()
                edit=page.get_by_role('dialog',name='Editar reserva R-economic',exact=True)
                await expect(edit).to_be_visible()
                await edit.get_by_role('textbox',name='Observaciones',exact=True).fill('Nota sin cambiar tarifa P05')
                await edit.get_by_role('button',name='Guardar cambios',exact=True).click()
                await expect(edit).not_to_be_visible()
                saved=f.sql(f"SELECT data FROM public.hotel_reservations WHERE hotel_id={f.literal(f.HOTEL)} AND id='R-economic'")
                assert saved['amount']==301.50 and saved['notes']=='Nota sin cambiar tarifa P05'
                await expect(page.get_by_role('dialog',name='Huésped Económico Sintético',exact=True).get_by_text('301,5 €',exact=True)).to_be_visible()
                print('NOTES EDIT PRESERVES FRACTIONAL TOTAL OK')
                await page.get_by_role('button',name='Editar reserva',exact=True).click()
                await expect(edit).to_be_visible()
                await edit.get_by_label('Noches',exact=True).fill('4')
                await edit.get_by_role('button',name='Guardar cambios',exact=True).click()
                await expect(edit).not_to_be_visible()
                await page.reload(wait_until='domcontentloaded')
                await page.get_by_role('tab',name='Lista',exact=True).click()
                await page.get_by_role('row').filter(has_text='Huésped Económico Sintético').click()
                await expect(page.get_by_text('Nota sin cambiar tarifa P05',exact=True)).to_be_visible()
                saved=f.sql(f"SELECT data FROM public.hotel_reservations WHERE hotel_id={f.literal(f.HOTEL)} AND id='R-economic'")
                assert saved['amount']==402 and saved['outDay']==offset+4 and saved['checkOutDate']==str(today+timedelta(days=4))
                await page.screenshot(path=str(f.OUT/'p05-fractional-reloaded.png'))
                print('FRACTIONAL EXTENSION COMMITTED AND RELOADED OK')
                await ctx.close(); await browser.close()
            except Exception:
                print('FAILED at',page.url)
                print(await page.locator('body').aria_snapshot())
                await page.screenshot(path=str(f.OUT/'p05-failure.png'))
                raise
        (f.OUT/'p05-result.json').write_text(json.dumps({'status':'passed','scope':'capacity, notes, extension, reload; synthetic auth + local SQL'},indent=2))
        print('P05 BROWSER ACCEPTANCE PASSED:',f.OUT)
    finally:
        subprocess.run(f.RUN+[str(f.BIN/'pg_ctl'),'-D',str(f.WORK/'pg'),'-m','immediate','stop'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

if __name__=='__main__': asyncio.run(main())
