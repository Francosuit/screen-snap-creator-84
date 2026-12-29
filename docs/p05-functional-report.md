# Suite Hotel OS — P0.5: cierre funcional acotado y preparación comercial

Fecha: 29/12/2026. Base verificada antes de editar: `fc76304`, árbol limpio.

## Dictamen

Suite tiene un PMS central con reservas, huéspedes y operaciones persistidas por hotel. No es todavía un PMS comercial integral ni un SaaS listo para vender sin condiciones. Esta fase revisa los siete bloques solicitados, corrige cuatro defectos acotados y una diferencia de presentación, y entrega los pendientes en orden de ejecución. No reconstruye módulos ni repite la auditoría de seguridad P0.4.

**Producción permanece bloqueada.** No se ejecutó SQL en Lovable Cloud, no se consultaron ni cambiaron datos de clientes, no se crearon cuentas reales, no se modificaron credenciales, no se conectaron hoteles/canales ni se publicó. El respaldo descargado y restaurado en un destino privado, más autorización posterior, siguen siendo requisitos independientes.

La P0.5 entrega diagnóstico y correcciones verificadas en aislado; **no declara cerrado todo el PMS ni habilita el lanzamiento**.

## Evidencia y límites

- Suite completa en PostgreSQL local desechable: **398/398 pruebas, 45 archivos, ninguna omitida**. Se conservan las 385 previas y se añaden 13; no se reducen sus expectativas.
- Ejecución final: 08:47:42 UTC, 15,42 s; evidencia `/tmp/suite-phase2-run.3vcgJw`.
- Justificación de repetir la suite: `data.ts`, `reservations.ts` y el store central se comparten entre reservas, limpieza, recepción, API y revenue; cambiar sus cálculos requiere comprobar regresiones transversales. No se repitieron escaneos de seguridad, auditorías remotas ni consultas productivas.
- Regresiones nuevas: 9 del handler API de lectura, 2 de reglas de edición, 2 del store con persistencia simulada y remontaje.
- Navegador a 1280×1800: identidad de recepción sintética, solicitudes interceptadas y PostgreSQL real local con migraciones y borradores P0.4. Rechazo por capacidad, cero huésped parcialmente guardado, reintento confirmado, recarga, edición de notas conservando 301,50 €, ampliación a 402 € y fechas coherentes tras recarga.
- Script reproducible: `scripts/p05-browser.py`, reutiliza el transporte aislado existente; crea y detiene su clúster, no reenvía datos a Cloud. Última evidencia de navegador: `/tmp/browser/phase2-qz0iir81`.
- Capturas de capacidad y ficha recargada inspeccionadas. La API se ejercita mediante handlers con transporte sintético y firmas reales; **no mediante HTTP a un sistema externo**.
- Comprobación automática de tipos: entradas `build OK` posteriores a los cambios. Compilación Vite de producción ejecutada; no equivale a publicación.
- No se comprobaron nuevas ejecuciones de GitHub, rendimiento bajo carga, operación con personal real ni restauración de un respaldo real. Los recuentos productivos de informes anteriores no se presentan como actuales.

## Mapa funcional actualizado

Leyenda: **implementado** = código y camino de persistencia; **validado en aislado** = pruebas de ese camino, no uso productivo; **parcial** = faltan reglas o integración; **ausente** = no encontrado en las superficies revisadas.

| Bloque | Fuente y persistencia | Estado y límite |
|---|---|---|
| Reservas manuales | `reservas.tsx` → acciones del store → `suite_apply_operations` → `hotel_guests` + `hotel_reservations` | Implementado y validado en aislado. Esta fase comprueba creación/reintento/recarga. Capacidad comprobada ahora en el store; enforcement SQL integral queda pendiente. |
| Edición, cancelación, no-show | `checkReservationEdit`, `checkStayChange`, `withEvent`; misma cola central | Implementado. Céntimos corregidos y comprobados. Cancelaciones conservan filas y liberan disponibilidad. Traslados en curso siguen parciales. |
| Huéspedes | `GuestEditor`, `updateGuest`, huéspedes compartidos por hotel | Implementado, edición por cola central cubierta por suite previa. No se hizo un recorrido nuevo de cada campo en navegador. |
| Habitaciones | `hotel_rooms` + `suite_edit_room`; housekeeping/OOS en `hotel_room_operations` | Implementado, configuración separada de operaciones. No se rehace el editor ni se cambian copias del mundo. |
| Disponibilidad | `availableRooms` y `distributionSnapshot`; intervalos semiabiertos, canceladas/no-show/finalizadas excluidas, OOS excluido | Implementado. Nueva prueba de ocupación más allá de 500 reservas. No es un inventario tarifario por tipo/plan ni una restricción de venta por día. |
| Tarifas | Tarifa base por habitación; importe de reserva; `revenue.ts` comparte reparto por noches | Parcial. Ediciones sin cambio de estancia preservan total; no hay calendario de tarifas/restricciones comercial completo. |
| Check-in | Reserva vigente + habitación lista; historial y estancia en lote central | Implementado y cubierto en aislado. No procesa pagos ni envía mensajes reales. |
| Check-out | Finaliza estancia, ajusta fecha, marca habitación sucia y reutiliza/crea tarea en lote atómico | Implementado y cubierto en aislado. Piloto sin caja; no acredita cobro. |
| Historial | Eventos de reserva en JSON; `audit_log` SQL; historial de limpieza/configuración | Implementado por entidad. Actividad del dashboard es de sesión, no un visor completo de auditoría duradera. |
| Limpieza | Tarea + estado de habitación, temporizador y revisión independiente | Código implementado y validado con paquete P0.4 local. No se despliega ese paquete en producción. Históricos sin actor auditado siguen pendientes, sin inventar ejecutor. |
| Mantenimiento/incidencias | `reportIssue`, tarea vinculada, inicio/fin y estados en mismo lote | Implementado; suite conserva rechazo/reintento y consistencia. No se crean avisos externos ficticios. |
| Tareas libres/asignaciones | `CreateTaskDialog`, `createTask`, roster del hotel; guard SQL preparado | Implementado y validado en aislado. No existe un rol nuevo de gobernanta. |
| Paneles por puesto | `RoleHomes`, inicio, `RevenueBoard`, Control | Datos operativos/reservas reales; analítica fija de Control limitada a demo. Colas personales y algunas etiquetas/controles requieren ajuste. |
| API propia | Rutas públicas, HMAC, mappings, idempotencia y RPC atómico PMS | Implementada para reservas y disponibilidad; limitada, no representa todavía el establecimiento completo. Ninguna OTA se da por conectada. |
| Alta/invitaciones/personal | Auth, mundo→hotel, invitaciones con token, `hotel_members` | Implementado, con brechas de confirmación de primera persistencia y recontratación descritas abajo. Entrega del enlace manual, no correo automático operativo. |
| Planes/suscripciones | `suite_plans`, `suite_subscriptions`, historial, reglas puras | Estructura y pruebas existentes; integración comercial parcial. No hay flujo completo de contratación/facturación. |

## Correcciones realizadas

| ID | Defecto confirmado en código | Corrección | Demostración |
|---|---|---|---|
| P05-01 | `handleSuiteApiRead` exportaba `slice(0,500)` sin indicador ni continuación | Lectura por clave `id`, `limit` 1–500, cursor y lookahead; devuelve `pagination`. Mantiene las claves de respuesta existentes, no carga huéspedes para exportar reservas | 601 filas en dos páginas, tope de transporte de 137 filas, sin omisiones/duplicados; prueba separada de hotel ajeno/PII, calendarios e historial cero-noches |
| P05-02 | Handler de lectura privilegiado no comprobaba hotel activo/organización antes de cargar PMS | Usa `store.hotel`, verifica hotel activo y organización para **reservas y disponibilidad** | Ambas lecturas rechazan archivado antes de leer operaciones; permisos y firma inválida también rechazan |
| P05-03 | Edición normal infería tarifa con redondeo a euros enteros; 301,50 € / 3 noches podía pasar a 303 € | Preserva el total si habitación y número de noches no cambian; reutiliza `avgNightly` sin redondeo a euros en edición/ampliación y redondea el total a céntimos | Notas/pax conservan 301,50 €; 4 noches dan 402 €; total 100 €/3 ampliado a 4 da 133,33 €; guardado y recarga en navegador |
| P05-04 | Creación manual no respetaba capacidad aunque edición/importación sí la comprobaban | Store rechaza pax superior a capacidad configurada antes del lote huésped+reserva | Capacidad 2 / pax 3 no guarda huésped ni reserva; pax 2 confirma y recarga desde SQL local |
| P05-05 | `eur` mostraba 100,50 € como 101 € pese a persistir céntimos | Presentación hasta dos decimales, conserva aspecto sin decimales de importes enteros | Tabla y ficha verificadas en navegador: 100,5 € y 301,5 €, sin modificar importes almacenados |

No se corrige un dato histórico mediante reescritura. No se aprueba una política de descuento implícita. La corrección de tarifa mantiene la regla existente de tarifa media; no implementa tarifas diferentes por noche ni reparto de precio por habitación en un traslado.

## Arquitectura de la API hotelera

```text
Aplicación externa autorizada
  → ruta /api/public/suite/:integrationId/...
  → verificar clave/HMAC/permisos
  → resolver hotel desde integración almacenada
  ├─ GET reservas → página hotel-scoped → proyección sin identidad de huésped
  ├─ GET disponibilidad → conjunto de ocupación → reglas PMS → disponibilidad
  └─ POST evento → claim durable → planRevision → RPC atómico huésped+reserva
                                     → lectura posterior → registro de resultado

Futuros canales oficiales
  → adaptador independiente → contrato ChannelRevision → mismo motor inbound
  → persistir → comprobar → ACK → avanzar cursor durable
```

| Capacidad | Endpoint/camino actual | Estado |
|---|---|---|
| Consultar reservas | `GET /api/public/suite/:integrationId/reservations` | Implementado, paginado y validado con handler aislado. No exporta huésped ni notas. |
| Crear/modificar/cancelar | `POST` en la misma ruta; `booking_revision` canónica | Implementado; mapeo exacto, EUR, una habitación, no modifica estancia ya iniciada/finalizada remotamente. No acepta cualquier PMS externo sin adaptar su contrato. |
| Consultar disponibilidad | `GET /api/public/suite/:integrationId/availability?date=YYYY-MM-DD` | Implementado por habitación/día; incluye tarifa base, no calendario comercial de tarifas. Paginación de respuesta de reservas no limita su ocupación. |
| Datos del establecimiento | No hay endpoint dedicado en las rutas revisadas | Pendiente: proyectar configuración autorizada del hotel sin datos privados. |
| Habitaciones/tipos/inventario | Rooms usados internamente para disponibilidad/mapeo; no endpoint dedicado | Pendiente contrato de catálogo y distinción habitación física/tipo/unidades vendibles. |
| Tarifas/restricciones | `DistributionDay` y capacidades declaradas en contratos | No hay endpoints comerciales completos para tarifas diarias, estancia mínima, cierres de venta/llegada/salida. |
| Credenciales/documentación | `ApiManager`, funciones server y RPCs de creación/configuración/rotación/revocación | Implementado. Prueba de credencial es llamada al handler, no intercambio HTTP externo. |
| Canales | `channelConnectors`, cola y contrato canónico | Registro actual sin capacidades/adaptadores operativos. Código de cola no demuestra worker ejecutándose ni OTA conectada. |

### Contrato de paginación P0.5

Primera petición: `GET .../reservations?limit=500`. Continuación: `GET .../reservations?limit=500&cursor=<nextCursor codificado como parámetro URL>`. `pagination.hasMore=false` termina el recorrido. Se conserva `hotelId`, `reservations` y `excludedZeroNight`; se añade `pagination: { limit, hasMore, nextCursor }`.

El cursor es el último `id` consumido, incluso si la página solo contenía históricos cero-noches excluidos. No asumir que una página vacía termina: comprobar `hasMore`. Una inconsistencia de calendario en la página responde 422; la disponibilidad sigue comprobando el conjunto de ocupación completo. La enumeración por cursor **no es una instantánea transaccional**: cambios entre peticiones pueden modificar lo observado; requiere sincronización/versionado si un consumidor necesita snapshot estricto.

Autenticación existente: Bearer con clave de integración, `X-Suite-Timestamp` y `X-Suite-Signature-256`; HMAC SHA-256 sobre `timestamp + "." + cuerpo original`, ventana de frescura de cinco minutos. GET firma cuerpo vacío. POST verifica antes de interpretar JSON y usa `event_id`/`Idempotency-Key` para idempotencia.

**Limitación pendiente:** la firma GET no vincula método, ruta ni parámetros (fecha/cursor/limit). Preparar contrato v2 firmado con estos datos y migración compatible antes de usarlo como API integral; esta fase no cambia firmas ni credenciales existentes. No hay versión de API completa en la URL ni documento OpenAPI integral generado. Este informe describe el contrato actual, no anuncia v2 implementada.

### Defectos API aún abiertos

1. Identificadores externos: sanitización y truncado a 64 caracteres en `externalIds`; códigos distintos pueden colisionar. SQL espera precisamente ese formato. Resolver con identidad duradera y compatibilidad de mappings; no cambiar solo TypeScript y romper históricos.
2. OOS/capacidad se consultan al planificar, no se verifican integralmente dentro del commit. Preparar validación compartida bajo bloqueo para operaciones manuales/API, probar carrera con cambios de configuración.
3. `allReservations` reúne todo el hotel en memoria para ocupación. `hotel_rooms` y room operations tienen lecturas simples sujetas al tope Data API. Separar lectura por página de reservas (corregida) de consulta SQL acotada de ocupación/inventario (pendiente).
4. Evento, aplicación PMS y cierre del diario no forman una única transacción global. La revisión durable evita duplicar reservas, pero hace falta ensayar fallos después del commit y reconciliación.
5. Reintento `pending` está preparado en SQL P0.4: requiere mismo evento/hash enviado de nuevo; no hay nuevo worker ni reenvío autónomo desde la pantalla.
6. POST lee el cuerpo completo antes del control de tamaño del handler. Preparar lectura acotada, sin presentarla como resuelta por el límite posterior.
7. Separar prueba de contrato interno, prueba HTTP de sandbox propio y certificación/intercambio con canal oficial. No equivalen entre sí.

## SaaS y comercialización

| Área | Existe | Falta para comercializar |
|---|---|---|
| Alta de cuentas | Signup con resultado explícito, confirmación, identidad verificada | Campos de empresa/puesto recogidos no todos persistidos: signup envía display/company name y recuperación inicial deja position vacío. Retener datos soportados o dejar de pedirlos. |
| Alta de hoteles | Asistente, configuración y sincronización relacional | `createHotel` instala localmente y navega antes del autosave diferido de 1,5 s. Confirmar primera escritura, mantener borrador y permitir reintento sin duplicados. |
| Invitaciones | Token, caducidad, rotación/revocación y aceptación | Correo automático no operativo; reparto manual del enlace. En conflicto de miembro existente, `suite_accept_invite` no pone `active=true`: definir recontratación/reactivación o rechazar de forma explícita. |
| Personal | Lista, activo/inactivo, módulos permitidos, roles de invitación | No se encontró editor completo de puesto/perfil/rol de miembro existente; no mezclar cambio de rol con permisos solo visuales. |
| Planes | Catálogo Starter/Professional/Enterprise y precios nulos en semillas | Business acordado pero no integrado al catálogo asignable/tipos/restricciones. Precios y suplemento por hotel deben aprobarse; no inventar importes. |
| Suscripciones | Tabla, historial y reglas puras de acceso/transiciones | Lectura de catálogo y reglas no llamadas por el store/navegación principal. Paquetes de límites probados son borradores, no enforcement productivo. |
| Contratación | Estados definidos en tipos | Elección/administración global, trial de 30 días, vencimiento, upgrade/downgrade y acceso real coherentes entre servidor/interfaz. Preservar legacy sin suscripción. |
| Administración central | Datos/contratos parciales; tablero de lanzamiento independiente | No es administración comercial de organizaciones/planes/suscripciones. Falta flujo autorizado de administración global. |
| Facturación de Suite | No hay checkout/invoices/renovación comercial operativos en rutas revisadas | Proveedor y flujo aprobados, prueba de cobro/factura/renovación/cancelación y estados consistentes. Stripe fue mencionado pero aplazado: no activado aquí. |

Cobrar a un hotel por Suite y cobrar a un huésped por su reserva son dos sistemas diferentes. Ninguno se implementa como efecto lateral de este cierre.

## Paneles y continuidad operativa

- Propietario/dirección/recepción comparten inicio con ocupación, llegadas, salidas y métricas derivadas de reservas. No hay un panel comercial global completo. Ingresos por reserva no equivalen a dinero recibido.
- Housekeeping dispone de `HousekeepingHome`; mantenimiento de `MaintenanceHome`. En real, «Mis habitaciones/incidencias» listan tareas del departamento, no exclusivamente del usuario. Corregir etiquetas o incorporar cola personal por identidad fiable sin perder tareas libres.
- Gobernanta no es un rol separado. La supervisión está en dirección/otros roles ya autorizados distintos del ejecutor; no inventar un rol ni conceder facultades nuevas.
- Revenue filtra oportunidades al dibujar alertas, pero el contador y vacío usan lista sin filtrar. Unificar colección visible; las gráficas fijas/recomendaciones de Control siguen solo en demo.
- `RevenueBoard` inicia año/series con el primer conjunto y no reconcilia selección al cambiar hotel: revisar estado y probar cambio entre hoteles con coberturas distintas.
- No se automatizan notificaciones externas. Mensajes permanece oculto en hoteles reales; algunos textos de check-in todavía prometen comunicaciones pese a que ese efecto real no existe: ajustar el texto, no construir mensajería ficticia.
- Las acciones de operación comparten una cola y guardado atómico: personal no debe copiar reservas/huéspedes para limpieza o mantenimiento. Falta evaluar durante el piloto la fricción de asignar a todo el equipo desde recepción; no ampliar permisos arbitrariamente.

## Traslados y defectos mayores no modificados

`checkReservationEdit` valida una nueva habitación desde hoy para una estancia en curso, pero `editReservation` conserva la fecha de llegada original al reemplazar `room`. El guard SQL de solapamiento comprueba el intervalo almacenado completo. Puede aprobarse localmente un traslado que SQL rechaza, y el histórico representa todo el alojamiento en la habitación final. Además la edición no exige la preparación housekeeping que sí exige check-in.

**No se debilita SQL ni se cambia la semántica unilateralmente.** El cierre necesita acordar segmentos fechados de habitación y su efecto en disponibilidad, housekeeping, históricos y reparto económico. Hasta entonces no declarar completo el traslado en curso; incluir una contención explícita y una prueba real de guardado cuando se autorice ese trabajo. No se corrige con borrar reservas antiguas ni inventar una segunda estancia.

## Propuesta de permisos económicos — no implementada

| Puesto | Tarifa base | Descuento/gratuidad | Registrar pagos | Consultar saldo |
|---|---|---|---|---|
| Propietario / Dirección | Aprobar y modificar tarifas autorizadas con registro | Autorizar excepción, motivo, anterior/nuevo, actor y fecha | Autorizar operadores y correcciones auditadas | Solo saldo derivado de pagos persistidos |
| Recepción | Aplicar tarifa autorizada; no reescribir histórico al editar notas | Solicitar excepción; autonomía solo con base/tope aprobados | Registro manual si propietario aprueba ese flujo; no pasarela implícita | Según permiso de reservas y ledger real |
| Revenue | Proponer reglas/precios; aprobación según decisión empresarial | Proponer, no aprobar gratuidad automáticamente | Sin función automática de cobro | Agregados autorizados, no datos de pago privados por defecto |
| Limpieza / Mantenimiento | Sin modificar importe de reserva | Sin cambios | Sin registro | Sin datos económicos individuales |

Si se aprueba registro de pagos, diseñar primero ledger por reserva: importe/moneda/fecha/tipo/referencia/actor, anulación o reversión sin borrar historia y transacción hotel-scoped. Saldo = total autorizado menos pagos netos registrados; distinguir pagos, descuentos y gratuidades. **Hoy no hay ledger y el saldo sigue «No determinable».** No fijar porcentajes ni bloquear importe cero legítimo antes de una regla aprobada. El piloto actual sigue sin caja/pagos.

## Roadmap de comercialización en orden

| Orden | Trabajo | Dependencia | Aceptación concreta |
|---|---|---|---|
| 0 | Respaldo oficial descargado, inspeccionado y restaurado en privado | Archivo y destino autorizado por propietario | Evidencia de restauración/consistencia/acceso; autorización posterior separada. No sustituir por estas pruebas sintéticas. |
| 1 | Cierre PMS: alta confirmada, traslados y capacidades atómicas, errores de panel y textos honestos | Diseño de segmentos y tratamiento histórico acordados; trabajo local posible antes de producción | Rechazo/reintento/recarga y dos usuarios, misma disponibilidad en pantalla/API/commit, sin filas parciales |
| 2 | Paquete operativo P0.4 + tratamiento legacy + permisos de asignación | Paso 0 y autorización explícita antes de aplicar | Ensayo del paquete exacto/reversión sobre copia privada; no fabricar actores históricos |
| 3 | Piloto de cinco puestos con protocolo real | Pasos 0–2, cuentas/hotel/ventana autorizados | Día operativo: recepción→limpieza→revisión→mantenimiento→historial, errores/concurrencia y recuperación; sin caja |
| 4 | SaaS mínimo administrado | Precios, catálogo asignable, prueba 30 días, reglas y administración global aprobados | Alta→asignar plan→límite servidor/interfaz→cambio/vencimiento, aislamiento, legacy preservado |
| 5 | Contratación/facturación de Suite | Proveedor y flujo aprobados; paso 4 | Sandbox de factura/cobro/renovación/cancelación con estados auditablemente coherentes. No cobra automáticamente huéspedes |
| 6 | API integral v2 y tarifas/restricciones | PMS estable, contrato público versionado y mappings sin colisión | Establecimiento/tipos/inventario/tarifa/restricción + reservas/availability; HTTP privado end-to-end, firmas ligadas a solicitud, reconciliación |
| 7 | Motor web y primer canal oficial directo | Paso 6, autorización oficial/acceso de pruebas y certificación | Reserva nueva/duplicada/modificada/cancelada persistida y confirmada al proveedor; evidencia de intercambio real antes de «Conectado» |

Los pasos 1, 4 y 6 son desarrollos locales que pueden prepararse sin tocar producción, pero no eliminan dependencias funcionales. No se acumulan nuevas pantallas como sustituto de cierre. No se cambia a otro Channel Manager ni se reintroduce Quendoo.

## Archivos afectados y reproducción

- `src/lib/suite/api/suite-api-contracts.ts`: validación de cursor/límite.
- `src/lib/suite/api/suite-api.server.ts`: lectura hotel activo, paginación de reservas, disponibilidad separada.
- `src/routes/api/public/suite/$integrationId/reservations.ts`: parámetros GET de paginación.
- `src/lib/suite/data.ts`: total a céntimos.
- `src/lib/suite/reservations.ts`: conservar importe y tarifa media no redondeada a euros.
- `src/lib/suite/store.tsx`: capacidad manual, ampliación con `avgNightly` y presentación de céntimos.
- `src/test/suite-api-read.test.ts`: 9 nuevas pruebas del handler.
- `src/test/sprint03-reservations.test.ts`: 2 regresiones económicas.
- `src/test/operations-temporal.test.tsx`: 2 regresiones de store, capacidad explícita en fixture.
- `scripts/p05-browser.py`: navegador contra datos sintéticos en PostgreSQL local.
- `docs/p05-functional-report.md` y `roadmap.md`: entrega y pendientes.

Suite: `PGBIN=<directorio PostgreSQL local> bash scripts/phase2-isolated.sh`.
Navegador: `PGBIN=<directorio PostgreSQL local> python3 scripts/p05-browser.py`.
Compilación: `bun run build`. Tipos: evidencia automática `build-errors.log`, no se ejecuta `tsc` adicional.

El commit identificable de esta entrega contiene este informe y estos cambios; la copia adjunta registra su hash. No hay nueva migración productiva P0.5 ni cambios de secretos. Ningún hallazgo pendiente se marca corregido por aparecer en este documento.