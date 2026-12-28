# Revisión controlada P0 del piloto

Base de partida: `0d0e001`, árbol limpio al inicio. No se publica, no se aplican migraciones en Lovable Cloud y no se crean ni modifican cuentas, hoteles o reservas reales. Las únicas consultas a la base real son de lectura: definición de permisos/funciones y recuento económico.

## Alcance implementado

- Ejecución y revisión separadas. Housekeeping no aprueba ni devuelve ciclos; propietario, dirección o recepción pueden revisar únicamente el ciclo de otra identidad. No existe un rol nuevo de gobernanta: una supervisora debe utilizar un rol ya autorizado y tener acceso a Tareas.
- La identidad del inicio se contrasta con `audit_log.actor`. Se conserva el nombre visible y se añaden identificadores de ejecutor/revisor en nuevas acciones. No se reescriben históricos.
- Tareas libres en Tareas → Nueva tarea: descripción, habitación, departamento, persona o sin asignar, prioridad, fecha, hora y notas. Son tareas generales, independientes de la limpieza y de la avería: iniciarlas o terminarlas no cambia el estado de la habitación. En este alcance se exige habitación del hotel; tareas sin habitación quedan fuera.
- Se asigna al crear, a personas activas con acceso a Tareas y puesto compatible del mismo hotel. Dirección/propietario/recepción gestionan las asignaciones permitidas; personal operativo solo puede asignarse a sí mismo. No se añadió un editor posterior de reasignación.
- El formulario espera el resultado real de la cola central de guardado. Un rechazo conserva el formulario y permite reintentar; no se anuncia éxito optimista.
- Registro económico revisado: 41 reservas reales, las 41 con `amount`, ninguna con campos de pagos. La ficha conserva el importe total y señala pagos sin registro, saldo no determinable y cobro no verificado. No hay nueva caja, pasarela ni registro de pagos; check-in/check-out no prueban cobro.
- Mensajes permanece disponible solo en demo; los cinco puestos sintéticos comprueban menú y acceso directo cerrado en hoteles reales.

## SQL preparado, no aplicado

Aplicar **solo** `docs/0024_pilot_review_bundle.draft.sql` si, posteriormente, se autoriza. No aplicar también sus partes: contiene íntegramente `0024_operations_permissions.draft.sql` y `anon-table-privileges.draft.sql` dentro de una transacción. No hay nuevas tablas ni borrado o migración de datos.

Objetos afectados:
- `hotel_tasks`: política `operational_insert`; disparadores de integridad de limpieza, mantenimiento, identidad/asignación y auditoría.
- `hotel_room_operations`: integridad de transición respaldada por tarea.
- `hotel_incidents`: auditoría de alta, cambio, resolución y borrado autorizado.
- `audit_log`: política de lectura operacional, índice de historial y retirada de permisos de escritura/truncado a clientes. La escritura de auditoría queda en el disparador autorizado, con actor verificado.
- Funciones nuevas: `suite_cleaning_integrity`, `suite_maintenance_integrity`, `suite_cleaning_room_integrity`, `suite_operations_audit`, `suite_task_identity_guard`.
- Funciones sustituidas: `suite_apply_operations` conserva SECURITY INVOKER, bloqueo por hotel y comparación antes de escribir; `suite_operational_guard` permite nuevos identificadores de ciclo, que valida el nuevo disparador.
- Retirada de TODOS los privilegios de tabla de `anon` en las 24 tablas enumeradas literalmente en el paquete. No se amplían permisos de usuario autenticado, funciones públicas ni tablas de proveedores. La excepción es la lectura operativa de historial y la creación de tareas de su propio departamento ya solicitadas.

### Permisos antes y después

| Operación | Antes verificado el 28/12 | Después propuesto |
|---|---|---|
| Privilegios de tabla anon en las 24 tablas | SELECT/INSERT/UPDATE/DELETE y auxiliares otorgados, todavía sujetos a RLS | Sin privilegios de tabla; RLS y funciones conservados |
| Crear limpieza como housekeeping | No permitido por política INSERT | Permitido en su departamento, con Tareas |
| Reportar avería como housekeeping | La tarea vinculada impedía el lote | Tarea de mantenimiento pendiente + incidencia vinculadas, guardadas juntas |
| Aprobar limpieza | Campos de revisión permitidos por el guardián anterior | Solo propietario/dirección/recepción distintos del ejecutor verificado |
| Historial operacional | Lectura propietario/dirección; privilegios directos amplios pero RLS bloqueaba cambios | Lectura por puesto/departamento autorizado; no escritura ni truncado directo |
| Asignar tarea libre | Sin comprobación específica de identidad/departamento | Persona activa del hotel, puesto/módulos compatibles; operativos solo a sí mismos |
| Reservas, huéspedes, configuración, API y datos de proveedores | Políticas y contratos existentes | Sin ampliación de acceso ni cambios de campos económicos |

## Comprobaciones previas y respaldo

1. No ejecutar ahora. Revisar SQL y riesgos con Franco y guardar autorización explícita del paquete concreto.
2. Ejecutar solo las consultas de `docs/pilot-review-preflight.sql`; conservar resultados privados de funciones, políticas, ACL, disparadores y recuentos. Abortar si difieren de lo documentado; regenerar la reversión con los valores del instante anterior al despliegue.
3. Comprobar que no existan ya los cinco disparadores/funciones del borrador. El paquete es de aplicación única, no una actualización idempotente.
4. Revisar ciclos históricos completados sin identidad de inicio en auditoría. Se conservan, pero no se pueden aprobar automáticamente bajo la nueva regla; requieren resolución controlada y un nuevo ciclo, nunca inventar al ejecutor.
5. Guardar la versión de código anterior identificada. Para respaldo de datos: More → Database → Manage → Settings → Export data de Lovable. Descargar y custodiar el respaldo privadamente; verificar su contenido antes de autorizar. No se generó un respaldo de datos reales en esta ejecución, ni se ofrece como una restauración automática.
6. Detener escrituras operativas durante aplicación/reversión, acordar ventana y responsable. Probar paquete y reversión sobre copia aislada y verificar cuentas por puesto antes de usarlo en un hotel real.

## Procedimiento de reversión

`docs/0024_pilot_review_rollback.draft.sql` restaura las dos definiciones de función leídas de la base el 28/12, la política INSERT anterior y solo los privilegios de la línea base. Retira únicamente los objetos añadidos. Conserva todas las filas operativas y el historial generado; no elimina tareas, reservas ni auditoría.

Después de autorización: detener escrituras, comprobar instantánea previa, ejecutar la reversión revisada en transacción, restaurar la versión previa del código y comprobar lectura, reserva, check-in/check-out, permisos y API antes de reabrir. La reversión restituye también los antiguos privilegios anon: es retorno a la línea base, no una recomendación de seguridad. Si hubo nuevas escrituras, la reversión no deshace sus datos; resolverlas de forma auditada, sin borrados masivos. La importación/restauración del respaldo completo necesita un procedimiento separado validado; no se presupone una función de importación en la pantalla de exportación.

## GitHub: evidencia leída, sin cambiar ajustes ni fusionar PR

Repositorio: `Francosuit/screen-snap-creator-84`. La API devuelve `private: false`; no se modificó la visibilidad. Estas evidencias pertenecen a **0d0e001**, no al nuevo commit de esta entrega:
- CI completado con éxito: https://github.com/Francosuit/screen-snap-creator-84/actions/runs/52258904379
- CodeQL completado con éxito: https://github.com/Francosuit/screen-snap-creator-84/actions/runs/52258904383
- Dependabot Bun completado con éxito: https://github.com/Francosuit/screen-snap-creator-84/actions/runs/52258907112
- Dependabot GitHub Actions completado con éxito: https://github.com/Francosuit/screen-snap-creator-84/actions/runs/52258907161
- Dependabot generó siete PR abiertos. No se fusionaron ni se actualizaron dependencias por esos PR.
- `secret_scanning`, `secret_scanning_push_protection` y `dependabot_security_updates`: **disabled** según configuración recibida. Las actualizaciones programadas de Dependabot sí tienen evidencia, pero no equivalen a actualizaciones automáticas de seguridad activadas.
- No se enumeraron ni mostraron secretos o alertas con sus valores. Éxito de CodeQL no equivale a certificación de seguridad ni ausencia de todas las vulnerabilidades.

### Pasos para el propietario: Secret Scanning

En GitHub, abrir el repositorio → **Settings** → sección **Security and quality** → **Advanced Security**. Junto a **Secret Protection**, pulsar **Enable**, revisar el impacto y confirmar **Enable Secret Protection**. Dentro de Secret Protection, junto a **Push protection**, pulsar **Enable**. Revisar luego **Security** → alertas de secret scanning. La documentación indica que el análisis de secretos de repositorios públicos corre gratuitamente; la configuración de alertas/protección recibida aquí sigue desactivada. No cambiar la visibilidad a público para habilitarlo: este repositorio ya figura público, y no se amplió acceso.

Fuentes oficiales:
- https://docs.github.com/en/code-security/how-tos/secure-your-secrets/detect-secret-leaks/enable-secret-scanning
- https://docs.github.com/en/code-security/how-tos/secure-your-secrets/prevent-future-leaks/enable-push-protection

## Riesgos y puerta de cuentas reales

- El SQL todavía no existe en producción: la interfaz nueva no acredita que las operaciones nuevas estén autorizadas allí. No publicar esta versión antes de la revisión coordinada de código + SQL.
- La supervisora usa un rol existente; recepción es revisor autorizado ya existente, pero no se creó permiso especial de gobernanta.
- Histórico sin actor verificado: no hay autoaprobación ni backfill inventado.
- Personas sin nombre/correo utilizable deben completar su ficha antes de asignarlas. Un nombre no determina identidad: valida el identificador y el hotel.
- No hay pagos registrados ni saldo exigible comprobado. El registro mínimo de pagos puede evaluarse después, separado de pasarela/caja y con autorización de alcance.
- Pruebas con cuentas reales, activación de Secret Scanning, respaldo real, aplicación del SQL y verificación GitHub del nuevo commit esperan al propietario/autorización. No se declaró el piloto terminado.

## Archivos de esta entrega

- Motor y reglas: `src/lib/suite/store.tsx`, `data.ts`, `staff-access.ts`, nuevo `task-rules.ts`.
- Pantallas: `src/routes/tareas.tsx`, `hotel.tsx`; nuevo `src/components/suite/CreateTaskDialog.tsx`; `RoleHomes.tsx`, `panels.tsx`.
- Pruebas: nuevo `src/test/pilot-task-rules.test.ts`; ampliación de `phase2-safety.integration.test.ts`, `sprint02.test.tsx`, `launch-flow.integration.test.ts`; `scripts/phase2-browser.py`.
- Preparación: `docs/0024_operations_permissions.draft.sql`, nuevo paquete único `0024_pilot_review_bundle.draft.sql`, reversión `0024_pilot_review_rollback.draft.sql`, precomprobaciones `pilot-review-preflight.sql`, este informe y `roadmap.md`.
- No se cambiaron los archivos de migraciones aplicadas, administradores, correo, credenciales, planes ni contratos de API. Los archivos de CI, CodeQL y Dependabot se leyeron, no se modificaron.

## Evidencia del navegador

Recorrido completado en Chromium a 1280×1800, contra PostgreSQL desechable y autenticación sintética: camarera, técnico, recepción, supervisora y administradora. Se bloqueó todo envío de datos de pruebas a Cloud. Inicio/fin de limpieza, desconexión, rollback, guardado pendiente, reintento, recarga, historial, creación de limpieza sin tarea previa, avería vinculada, reparación, tarea libre asignada, rechazo y reintento conservando formulario, inicio/fin sin alterar habitación, ficha económica honesta y aprobación por una persona diferente pasaron. El historial verificó un solo inicio y un solo fin con la identidad de camarera y una aprobación con la identidad de supervisora. Mensajes estuvo cerrado por menú y URL en los cinco puestos.

La prueba de navegador no valida las credenciales/cuentas reales ni integraciones OTA externas. La captura de la tarea confirma el responsable y estado completado; las afirmaciones de aprobación y ficha económica se apoyan además en las comprobaciones de pantalla, no en capturas durante la animación de apertura.

## Resultado de verificaciones

- Suite completa: **341/341**, 43 archivos, cero fallos y cero omitidas; preserva las 326 pruebas previas y añade 15. Incluye aislamiento, concurrencia, rollback, reservas, huéspedes, recepción, check-in/check-out, API, planes e invitaciones, además de las nuevas reglas y reversión.
- Dos pruebas existentes se adaptaron al nuevo contrato funcional: ya no se usa la misma identidad para ejecutar y revisar. Se conservaron sus comprobaciones de duración, nuevo ciclo, devolución, reservas e historial. No se cambiaron los resultados esperados de seguridad para ocultar fallos.
- TypeScript: última entrada de comprobación de la plataforma `build OK` tras los cambios. Compilación de producción `bun run build`: exit 0, sin publicar.
- Navegador aislado: recorrido por cinco puestos exitoso, incluido fallo/reintento de tarea libre y lectura económica. No es una validación con cuentas reales.
- Reversión: ejecutada y probada dentro de una transacción desechable; restaura funciones y privilegios de línea base, elimina disparadores nuevos y conserva el historial.
- `git diff --check`: sin errores. No se modificaron dependencias ni se ejecutaron fusiones de Dependabot.
- Las revisiones de GitHub de esta nueva versión todavía no se han ejecutado/verificado: solo se verificó `0d0e001` y las propuestas de Dependabot.
