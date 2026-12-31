# P0.7-A — cierre técnico aislado, 31/12/2026

## Resultado y alcance

Cierre técnico del bloque de tarifas existente en entorno aislado. No se reconstruyeron pantallas, PMS ni API. No se aplicó SQL en Lovable Cloud, no se publicó, no se habilitaron cobros ni OTAs y no se modificaron reservas reales. Este cierre no significa lanzamiento productivo ni cierre del resto de P0.7.

## Error original y solución

PostgreSQL 18.7 reprodujo `syntax error at end of input`, posición 3066, al crear `suite_tariff_guard` en `docs/0027_p07_tariffs.draft.sql`. La expresión PL/pgSQL era `v<CASE ... END OR v>CASE ... END THEN`; el analizador de la condición IF requería delimitar las expresiones CASE. Se corrigió a `v<(CASE ... END) OR v>(CASE ... END)`, sin cambiar los límites ni las reglas.

Primera reproducción: 11 pruebas no ejecutadas por fallo de preparación; evidencia `/tmp/suite-phase2-run.Mstmeo`. Tras corregir SQL, se ejecutaron las 11 y aparecieron 3 errores en las fixtures: identidad de propietario residual al insertar un miembro y dos huéspedes sintéticos sin nombre. Se limpió la identidad solo en la preparación administrativa local y se añadieron nombres sintéticos. No se debilitó ningún permiso ni expectativa.

## Pruebas: distinguir resultados acumulados y ejecución actual

| Grupo | Aprobadas | Fallidas finales | Omitidas pendientes |
| --- | ---: | ---: | ---: |
| 43 pruebas ya aprobadas en la entrega anterior, conservadas sin repetir | 43 | 0 | 0 |
| 11 pendientes, ejecutadas ahora en PostgreSQL nuevo | 11 | 0 | 0 |
| Total del conjunto solicitado, acumulado entre ambas entregas | **54** | **0** | **0** |
| Regresiones adicionales API P07 ejecutadas ahora | 2 | 0 | 0 |

No se afirma una nueva ejecución de las 54 ni de las 435 históricas. Ejecución actual: 13 pruebas aprobadas (11 SQL + 2 API). El filtro `-t P07` dejó 17 pruebas anteriores del archivo API sin repetir intencionalmente; no forman parte de las 11 pendientes. Los fallos iniciales quedan documentados, no ocultos.

Comandos:

- `PGBIN=<PostgreSQL 18.7 bin> bash scripts/phase2-isolated.sh src/test/tariffs.integration.test.ts`
- `bun run test --maxWorkers=2 src/test/suite-api-read.test.ts -t P07`

Evidencia SQL final: `/tmp/suite-phase2-run.ra3yyl/tests.log`. Los clústeres locales se crearon desde cero y se detuvieron al terminar.

Las 11 pruebas cubren lectura exacta y versiones; vigencias, prioridad y cierres; edición obsoleta y alta repetida; separación entre hoteles; recepción solo lectura y visitantes sin acceso; revenue autorizado, miembros inactivos y hotel archivado; límites y destinos inválidos; temporadas solapadas con/sin prioridad; protección de escritura directa; reservas históricas sin recalcular; dos editores concurrentes; dos reservas concurrentes sin sobreventa; reversión exacta sin eliminar reservas.

## Navegador

Comprobado contra el servidor local, Chromium headless, 1280×1800, con transporte sintético de acceso y **consultas/RPC reales a PostgreSQL aislado bajo la identidad correspondiente**. Ninguna solicitud de datos fue enviada a Cloud.

- Fallo de guardado: conserva formulario y no crea un plan.
- Reintento: guarda y confirma versión 1.
- Recarga: recupera importe 125,50 €, vigencia y prioridad 3 de temporada.
- Cotización desde planes guardados: 150 + 150 + 125,50 = 425,50 €.
- Cierre de temporada: guarda versión 2, persiste tras recarga y rechaza cotización.
- Reserva sintética previa conserva importe 240.
- Sin errores de ejecución de página; capturas finales inspeccionadas.

Script conservado: `scripts/p07-browser.py`. Evidencia final: `/tmp/browser/phase2-25f899l9`, capturas `p07-quote.png` y `p07-closed.png`. Dos intentos previos del navegador fallaron por el transporte de prueba sin filtro `gt` y por esperar dos decimales cuando el formato actual muestra `425,5 €`; se corrigieron las pruebas, no el comportamiento de la aplicación.

## API existente

Dos regresiones nuevas llaman al handler real `handleSuiteCatalogRead` con una solicitud v2 firmada y un transporte de datos sintético. Verifican total 42550 céntimos, versión de plan, carácter consultivo, habitación fuera de servicio, firma inválida al modificar huéspedes, vigencia, cierre y conservación de reservas. No se creó una segunda API.

La persistencia SQL y la interfaz se comprobaron contra PostgreSQL real local; el handler API se verificó con transporte sintético. No se afirma una llamada HTTP externa autenticada extremo a extremo ni conectividad productiva.

## TypeScript y compilación

Control automático posterior al último cambio TypeScript: `build OK`, 31/12/2026 09:34:06 UTC en `/tmp/observability/build-errors.log`.

`bun run build`: exit 0; compilación cliente/servidor correcta. Evidencia `/tmp/p07-final-build.log`. No se publicó el resultado.

## Migraciones preparadas

- `docs/0027_p07_tariffs.draft.sql`: agregado `hotel_tariff_plans`, permisos/RLS, validación y guardado con comparación de versión.
- `docs/0027_p07_tariffs.rollback.sql`: elimina exclusivamente el agregado tarifario y sus funciones; probado en transacción local.
- Dependencias aplicadas solo en aislado: migraciones existentes más borradores 0024, 0025 seguridad/límites y 0026 traslados.

## Pendientes restantes

No quedan bloqueos del cierre técnico P0.7-A en aislado. Uso real: esquema aún no desplegado; en un hotel real sin ese esquema Control puede mostrar el aviso y reintento de tarifas. Se mantiene bloqueado por respaldo descargado, restaurado y verificado, seguido de autorización expresa del propietario.

Fuera de esta misión y no iniciados: motor público con confirmación atómica, administración global, contratación, cobros y conectividad OTA. No se añadieron precios ni condiciones comerciales reales. Todos los datos y precios del recorrido son sintéticos.

## Versión

El commit descriptivo de esta entrega contiene este informe, la corrección SQL, las regresiones y el script reproducible. Su identificador se comunica en la entrega final y en la copia del informe para el propietario.
