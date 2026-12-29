# P0.6 — núcleo hotelero y continuidad SaaS

Fecha: 29/12/2026. Base verificada: `c2d2de3`. Trabajo exclusivamente local/aislado. No SQL ni datos reales, publicaciones, cobros o conexiones externas.

## Completado en esta fase

### Traslados
Una reserva conserva llegada, salida, huésped e importe. `room` es la habitación actual; `transfers` conserva origen/destino, día, instante ISO, motivo, usuario y nombre. Franco confirmó conservar el precio. Cambio de fechas separado para no imponer reglas comerciales nuevas.

Tramos [entrada,salida) derivados de la cadena: origen libre desde el día del traslado, noche del traslado en destino. Historial anterior retenido y protegido contra edición/eliminación. Misma ocupación en formulario, calendario, disponibilidad API e inbound. El calendario pinta cada tramo en su habitación; no inventa todo el historial en el destino final. Ingresos siguen contando una reserva, no cada traslado como venta nueva.

Destino limpio, activo, sin bloqueo/avería, capacidad suficiente y sin huésped físicamente alojado. Reserva + origen sucio + tarea de limpieza por el lote central existente. SQL verifica efectos al final del lote, bajo bloqueo del hotel y compare-before-write. Dos traslados concurrentes al mismo destino: uno gana; el otro se rechaza sin filas parciales. Reintento de lote antiguo no duplica tarea ni evento.

Sin reconstrucción de traslados antiguos desconocidos. No hay inventario por hora: hora para auditoría y noches para disponibilidad. Retrofechas/futuras rechazadas. Datos de ocupación por puesto incluyen tramos mínimos, sin motivos, identidades ni importes para limpieza.

### Alta confirmada
Se reutiliza el asistente de cinco pasos. Se conservan nombre/dirección/ciudad/categoría, plantas, habitaciones, capacidad, camas, equipamiento, tarifa base, zonas, departamentos, horarios, fachada y zona horaria.

La creación espera company_worlds → suite_sync_world, lectura de hotel y habitaciones y zona horaria antes de seleccionar/navegar. Si falla, conserva formulario y no instala un hotel fantasma. Identificador estable en reintento de ese formulario. Cola de guardados existente y guardia de identidad evitan que un autosave antiguo reemplace el alta. Validación de habitaciones duplicadas/configuración antes de enviar; límites autorizados siguen en SQL P0.4, nunca se sustituyen por checks del navegador.

No garantiza idempotencia tras cerrar por completo el formulario sin recuperar su identificador: si se pierde una respuesta y se abandona el formulario, revisar hoteles guardados antes de empezar un alta nueva.

### API
Extensión de la misma API con catálogo hotel/rooms/rates/inventory, firma v2 ligada a ruta/método/query, permisos y ámbito existentes, filtros, paginación y errores explícitos. Lectura de reservas añade tramos sin PII. Tarifas son base almacenada; restricciones no configuradas, no se inventan. Contrato y arquitectura del motor en `docs/p06-api-contract.md`.

## Estado del alcance amplio

| Bloque | Estado real / qué falta |
|---|---|
| Reservas, huéspedes, recepción, limpieza y averías | Módulos existentes preservados; traslados completados y probados en aislado; producción todavía sin borradores 0024–0026 |
| Alta y configuración | Asistente existente y alta confirmada; no se reconstruyen editores de habitación. Panel inicial sigue siendo asistente + hotel digital + Personal/Configuración existentes |
| Empleados | Invitaciones por enlace y roles/módulos existentes; no alta sin invitación. Correo automático depende del dominio; recepción no obtiene permiso nuevo para gestionar todo el personal |
| Tarifas y disponibilidad | Base por habitación, capacidad, OOS y noches disponibles; tarifas estacionales, restricciones y reglas comerciales avanzadas pendientes |
| Motor público | Arquitectura preparada, no publicado ni implementado como producto completo; requiere oferta/confirmación/autorización pública |
| SaaS clientes | Identidad/empresa/hoteles existentes, aislamiento preservado. Alta confirmada elimina navegación prematura; no es contratación comercial completa |
| Planes y límites | Catálogo persistente existente; SQL de límites P0.4 conservado/probado. Business y asignabilidad completa siguen pendientes; no se inventan valores |
| Suscripciones | Persistencia/reglas existentes, sin integración comercial completa con store/administración central. Sin suscripción mantiene comportamiento legacy acordado |
| Administración SUITE | Separada por reglas de administración global existentes; no se crea superadmin improvisado ni se da a propietarios capacidad de administrar otros clientes |
| Contratación | Pendientes catálogo/precios/flujo comercial y administración central aprobados; sin pasarela, facturas ni cobros |
| Dashboard | Inicio existente ya calcula ocupación, llegadas, salidas, reservas, disponibles, limpiezas, alertas y actividad de sesión; ingresos según revenue.ts, nunca pagos. Averías/tareas tienen módulos y alertas; no nueva analítica inventada |
| OTAs | Ninguna nueva conexión real verificada. Booking/Expedia/Airbnb requieren accesos oficiales, pruebas y certificación |

## Riesgos y dependencias

- No publicar código de traslados con SQL antiguo: su guard valida toda la estancia contra el destino. Paquete 0024+0025+0026 y código deben ensayarse sobre respaldo restaurado privado antes de producción.
- Reversión conserva filas, pero el código/SQL anterior no comprende los tramos nuevos. Revertir con traslados existentes no permite operar silenciosamente con ocupación antigua: detener escrituras, conservar historial y usar versión compatible o forward-fix.
- Respaldo real todavía pendiente; pruebas sintéticas no sustituyen restauración. Autorización posterior separada.
- Hora del evento registrada, no inventario horario. Origen puede volver a venderse desde ese día, pero check-in exige limpieza como siempre.
- Tarifa base no es cotización estacional ni inventario comercial de categorías. Falta modelo aprobado de restricciones/ofertas.
- Pruebas HTTP de nuevas rutas con credenciales reales y CI/CodeQL nuevos no realizadas en esta fase; handlers sí cubiertos por pruebas sintéticas. No acceso externo ni producción.
- Dashboard muestra actividad de sesión, no un diario global auditado; las auditorías persistentes existentes siguen separadas. Notificaciones externas/mensajes reales no implementados.

## Migraciones preparadas, nunca reales

- `docs/0026_p06_transfers.draft.sql`: funciones de tramos, guardia de cadena/responsable/destino/capacidad, efectos de limpieza, prevención de borrado, reemplazo mínimo de overlap en guard existente y lectura mínima por puesto.
- `docs/0026_p06_transfers.rollback.sql`: retira únicamente objetos de esta fase y restaura funciones anteriores; no borra filas.
- Requiere borradores 0024 y 0025 previos. No editar historial de migraciones Drizzle ni aplicar mediante herramientas productivas.

## Evidencias y reproducción

Suite final: **435/435 aprobadas en 48 archivos, ninguna omitida** (398 previas + 37 regresiones), PostgreSQL 18.7 local; 20,32 s. Evidencia `/tmp/suite-phase2-run.qhXZnM`. Tipos automáticos: build OK después del último cambio funcional. La reversión exacta preserva filas y restaura la función anterior; no equivale a permiso para revertir producción. Scripts guardados:
- `PGBIN=<PostgreSQL local> bash scripts/phase2-isolated.sh` — suite completa, bases desechables, maxWorkers=2, sin variables de conexión productiva.
- `PGBIN=<PostgreSQL local> python3 scripts/p06-browser.py` — solicitudes interceptadas, identidades sintéticas, SQL real local. Cluster detenido al acabar/fallar.
- `bun run build` — compilación; tipos según log automático.

Navegador validado: `/tmp/browser/phase2-2ys222g3` (rechazo del traslado con campos conservados; retry/recarga/historial/precio/ocupación; alta fallida sin navegación ni fila fantasma; retry con dos habitaciones, recarga y aislamiento desde recepción de otro hotel).

Dos incidencias de prueba resueltas: transporte no admitía PATCH de zona horaria existente; selector de nombre de hotel ambiguo. Se corrigió el transporte/selector, no se relajaron requisitos del producto. La captura de ficha durante animación se sustituyó por una captura enfocada y legible del diálogo; historial, motivo, responsable e importe comprobados visualmente.

## Roadmap comercial actualizado

1. Respaldo oficial íntegro restaurado en privado y autorización posterior (bloqueo obligatorio de producción).
2. Ensayo integrado 0024–0026+código sobre copia privada, revisión de datos históricos, reversión y cinco puestos.
3. Piloto PMS sin caja con operaciones, errores, concurrencia, alta y traslados reales autorizados.
4. SaaS administrado: catálogo Business/asignabilidad, precios aprobados, prueba 30 días, límites, suscripciones en navegación/acciones y administración SUITE separada. No vender reglas incompletas como contrato.
5. Contratación/facturación, solo después de proveedor/flujo aprobados; separado de cobros a huéspedes.
6. Completar tarifas/restricciones/oferta y firma v2 de escrituras/lecturas legacy, HTTP integral e idempotencia/reconciliación.
7. Motor público autorizado y primer canal oficial directo; confirmación real antes de «Conectado».

Los pasos funcionales locales no desbloquean automáticamente producción. No se declara completo HOTEL OS ni SaaS comercial por esta entrega.

## Archivos modificados

- `src/lib/suite/occupancy.ts`, `data.ts`, `reservations.ts`, `store.tsx`: tramos, guardado central, alta confirmada.
- `src/components/suite/panels.tsx`, `src/routes/reservas.tsx`, `src/routes/crear-hotel.tsx`: motivo/historial, calendario por tramos, espera/errores del alta.
- `src/lib/suite/api/pms.ts`, `suite-api-contracts.ts`, `suite-api-crypto.server.ts`, `suite-api.server.ts`: proyección de tramos y catálogo v2.
- `src/routes/api/public/suite/$integrationId/catalog/$resource.ts`: extensión de catálogo; árbol de rutas regenerado automáticamente.
- `src/test/room-transfers.test.ts`, `room-transfers.integration.test.ts`, `hotel-onboarding.test.tsx`, `operations-temporal.test.tsx`, `suite-api-read.test.ts`: 37 nuevas regresiones.
- `scripts/phase2-isolated.sh`, `scripts/p06-browser.py`: bases desechables y recorrido reproducible.
- Borrador/reversión 0026, contrato API, decisiones, este informe, `roadmap.md`, `src/lib/suite/AGENTS.md`.

No se modificó el catálogo comercial ni se asignaron suscripciones; no se ejecutó ningún SQL sobre Lovable Cloud.

Compilación de producción `bun run build`: aprobada (log `/tmp/p06-production-build-final.log`). El horario mostrado del traslado usa la zona del hotel, no la del navegador.

Ruta de catálogo comprobada por HTTP local sin credenciales: 400 `unsupported_api_version`, sin datos del hotel. No equivale a una validación HTTP autenticada integral.
