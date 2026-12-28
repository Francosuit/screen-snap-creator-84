# Suite Hotel OS — P0.2: preparación del piloto controlado

Fecha: 28/12/2026. Versión funcional examinada: `af76c0a74dc73d96e4935ce63cccee55987ef594`. Árbol limpio al inicio. Esta entrega agrega documentación y seguimiento; no modifica funcionalidades, dependencias, ajustes GitHub, usuarios ni datos reales. No publica ni aplica SQL a Lovable Cloud.

## Dictamen

Preparación técnica aislada validada; **piloto real no autorizado ni validado**. No solicitar ejecución inmediata mientras falten respaldo comprobado, decisión sobre los históricos y responsables/cuentas del protocolo. Una autorización futura debe identificar el paquete exacto y la ventana; no sustituye esas precondiciones.

## 1. Evidencias de la versión

- Suite ejecutada nuevamente: **341/341**, 43 archivos, cero fallos u omitidas. PostgreSQL desechable, puertos 54410/54411; motor, recepción, reservas, API, invitaciones, permisos, concurrencia, limpieza, tareas y reversión. Advertencias no bloqueantes de React `act()` en tres casos de sprint02: no se ocultaron ni cambiaron pruebas.
- Navegador Chromium 1280×1800: cinco identidades sintéticas, sin solicitudes reenviadas a Cloud. Limpieza inicio/fin, recarga, historial, rechazo de conexión y reintento; alta de limpieza sin tarea previa; avería y reparación; tarea libre asignada, rechazo/reintento/recarga/finalización sin cambiar habitación; revisión económica; aprobación por otra identidad. Mensajes cerrado para los cinco puestos.
- Paquete exacto completo y reversión ejecutados adicionalmente en PostgreSQL desechable (54430): filas idénticas en hoteles, habitaciones, huéspedes, reservas, tareas, averías, operaciones de habitación y auditoría; ambas funciones sustituidas y privilegios efectivos de las 27 tablas restaurados tras reversión. Tras paquete, cero tablas con SELECT efectivo para anon.
- CI de GitHub sobre el SHA completo: éxito; pasos Tipos, Compilación y Pruebas con PostgreSQL aislado realmente completados. [Ejecución CI](https://github.com/Francosuit/screen-snap-creator-84/actions/runs/52262416457).
- CodeQL sobre el mismo SHA: éxito. [Ejecución CodeQL](https://github.com/Francosuit/screen-snap-creator-84/actions/runs/52262416368). No equivale a ausencia de todas las vulnerabilidades; no se enumeraron alertas de CodeQL.
- Escaneo local de dependencias de producción: sin vulnerabilidades conocidas en 57 dependencias. No cubre dependencias de desarrollo ni es una auditoría general.
- Última comprobación de plataforma leída: `build OK`. No se recompila ni reconstruye la aplicación por una entrega documental; la compilación funcional está verificada por CI en af76c0a.

Evidencias temporales de esta sesión: `/tmp/suite-phase2-run.AJ5k1f`, `/tmp/browser/phase2-f29wnjzx`, `/tmp/p02-sql-en0ixwuu`. Se regeneran con los scripts del proyecto; no son archivos permanentes ni respaldos reales.

## 2. GitHub: activo no significa ejecutado

Repositorio leído: `Francosuit/screen-snap-creator-84`, público; no se alteró visibilidad.

| Control | Evidencia directa actual |
|---|---|
| CI | Ejecutado y aprobado en af76c0a; pasos comprobados |
| CodeQL | Ejecutado y aprobado en af76c0a |
| Dependabot por versiones | Configuración semanal Bun/mensual Actions; 7 PR abiertos del bot (#1–#7), ninguno fusionado en esta sesión |
| Alertas Dependabot | Desactivadas: API devuelve 403 con ese motivo; no es «cero alertas» |
| Actualizaciones de seguridad Dependabot | Desactivadas |
| Secret Scanning / Push Protection | Ambas desactivadas según configuración del repositorio |
| Protección main | API devuelve «Branch not protected»; lista de rulesets vacía |
| Revisión obligatoria de cambios | No hay regla de rama/ruleset que la exija |

Acciones manuales del propietario, no ejecutadas aquí:
1. Settings → Security and quality → Advanced Security → Secret Protection → Enable → revisar impacto y confirmar. Después Push protection → Enable. Revisar alertas en Security; no copiar valores de secretos a informes.
2. En Advanced Security, habilitar Dependabot alerts y Dependabot security updates; revisar las alertas generadas y los PR. Las actualizaciones por versiones no sustituyen estos controles. No fusionar siete cambios mayores/en grupo sin revisar pruebas y compatibilidad.
3. Settings → Code, planning, and automation → Branches → Add classic branch protection rule → patrón `main`. Propuesta: PR obligatorio, una aprobación independiente, resolución de conversaciones y comprobaciones CI/CodeQL obligatorias, sin force-push ni borrado. Seleccionar los nombres reales de checks ofrecidos por GitHub, no inventarlos. Acordar primero compatibilidad con la sincronización Lovable; no bloquear el guardado del proyecto sin revisar el flujo.

Fuentes oficiales consultadas:
- https://docs.github.com/en/code-security/how-tos/secure-your-secrets/detect-secret-leaks/enable-secret-scanning
- https://docs.github.com/en/code-security/how-tos/secure-your-secrets/prevent-future-leaks/enable-push-protection
- https://docs.github.com/en/code-security/tutorials/secure-your-dependencies/dependabot-quickstart
- https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/managing-a-branch-protection-rule

## 3. Impacto del SQL exacto, sin aplicar a producción

Paquete: `docs/0024_pilot_review_bundle.draft.sql`. Reversión: `docs/0024_pilot_review_rollback.draft.sql`. Ambos se entregan completos. Se comprobó que el paquete contiene byte por byte `0024_operations_permissions.draft.sql` y `anon-table-privileges.draft.sql`; no aplicar además sus partes.

### Comparación con Cloud, solo lectura

- 27 tablas públicas con RLS. 24 todavía conceden SELECT/INSERT/UPDATE/DELETE a anon, sujetos a RLS; las tres tablas de proveedores no tienen esos privilegios. No se concluye que los datos estén públicamente visibles solo por esos grants.
- Tablas/columnas necesarias, política `hotel_tasks.operational_insert`, tres disparadores `operational_guard` y funciones dependientes existen. Los cinco tipos de funciones/disparadores nuevos del paquete no están desplegados. Las dos definiciones reales sustituidas coinciden exactamente con las incluidas en la reversión.
- Políticas consultadas del esquema: ninguna para anon/PUBLIC. El paquete aborta si aparecen o si quedan privilegios efectivos anónimos después del REVOKE.
- Recuentos de lectura: 41 reservas, 43 huéspedes, 41 habitaciones, 79 tareas y 63 averías. **14 tareas de housekeeping completadas sin evento `cleaning_start` con identidad en el historial**. No equivale a 14 limpiezas pendientes de aprobación: requiere análisis por hotel/ciclo antes de decidir tratamiento.
- Las reservas conservan sus reglas; el paquete cambia la función compartida de guardado, por lo que exige regresión de reservas/huéspedes y API después de aplicación coordinada, aunque no migra sus filas.

### Objetos y permisos

| Objeto/acción | Antes real | Después propuesto |
|---|---|---|
| hotel_tasks INSERT | Gestión/recepción y mantenimiento de su departamento con Tareas | Añade housekeeping propio y tarea pendiente vinculada a avería del mismo lote |
| Identidad/asignación | Sin disparador específico del nuevo contrato | Asignado activo del hotel, puesto/módulos compatibles; operativo solo a sí mismo |
| Revisión limpieza | Sin nueva separación auditada | Propietario/dirección/recepción distintos del ejecutor verificado |
| Ciclo habitación/tarea | Guardián existente | Transiciones y tiempos coherentes, sin duplicados; guardado conjunto |
| Avería/tarea | Permisos existentes | Vínculo bidireccional y estados coherentes en lote atómico |
| audit_log | Lectura owner/director, permisos directos de escritura sujetos a RLS | Nuevo historial de tareas/averías; lectura operativa autorizada por departamento; retira escritura/truncado directo |
| 24 tablas privadas, anon | Grants amplios sujetos a RLS | Retirada de todos los privilegios de tabla |
| Motor compartido | SECURITY INVOKER, bloqueo por hotel y comparación previa | Conserva esas garantías y añade integridad final y distinción de permiso/conflicto |

Añade cinco funciones, seis disparadores (auditoría en dos tablas), una política de historial y un índice. Sustituye dos funciones y altera una política INSERT. No crea tablas, perfiles ni roles, no borra filas, no ejecuta backfill ni modifica importe/pagos. Dos funciones nuevas de identidad/auditoría son SECURITY DEFINER con search_path fijado y ejecución directa revocada; el comando operacional sigue SECURITY INVOKER. Revisar propietario de funciones y ACL del instante previo.

### Riesgos y límites que se conservan

- Paquete de aplicación única: una segunda aplicación colisiona con objetos nuevos. No ejecutarlo sobre un estado parcialmente distinto.
- Histórico sin ejecutor auditado: no inventar identidad ni aprobar automáticamente. Acordar tratamiento manual auditado/nuevo ciclo; no se incluye saneamiento automático.
- Recepción no puede operar tareas generales de mantenimiento. Puede reportar averías, pero reparar requiere mantenimiento o dirección/propietario.
- La lista de responsables proviene de hotel_members. Su RLS permite a recepción y operativos leer solo su propia fila; owner/director ven equipo. **Recepción no tiene actualmente un selector completo para asignar a colegas**, aunque el permiso de escritura pueda aceptar identidades autorizadas. Para este piloto, asignación de equipo por propietario/supervisora con rol director; no ampliar lectura del personal sin decisión.
- La lectura operacional actual permite a miembros leer tareas/averías del hotel; la interfaz filtra por departamento. No se promete aislamiento de lectura entre departamentos, ni exclusividad de ejecución al asignado: la autorización operacional es por puesto/departamento. Sí se conserva aislamiento entre hoteles.
- La supervisora usa `director` y sus permisos existentes, más amplios que solo limpieza. No existe un nuevo rol ni permiso de gobernanta.
- Despliegue de código y SQL debe coordinarse: la interfaz af76c0a no acredita autorización real de sus nuevas acciones en la base actual. No usarla operativamente antes de la validación.

## 4. Respaldo y reversión

**Respaldo real no disponible/comprobado en esta sesión.** Se preguntó al propietario; no se presume que exista. No se exportaron datos reales ni se utilizó pg_dump.

Antes de una autorización futura:
1. Exportar privadamente en Lovable: More → Database → Manage → Settings → Export data. Conservar fecha, custodio y recuentos; comprobar contenido. La exportación no demuestra que exista restauración automática ni importación en esa pantalla.
2. Acordar y validar por separado un procedimiento de recuperación del respaldo. Si no está validado, no ejecutar la migración.
3. Conservar código af76c0a y versión funcional anterior identificada; guardar funciones, políticas, ACL, índice y disparadores del instante previo. Repetir `pilot-review-preflight.sql`; cualquier diferencia obliga a revisar paquete/reversión.
4. Elegir responsable de ejecución, responsable de revisión y ventana con escrituras detenidas. No aplicar ahora.

Reversión preparada y probada localmente: elimina solo objetos nuevos, restaura las dos funciones y política INSERT anteriores y grants de línea base, en transacción. Conserva filas e historial. **También restituye antiguos privilegios anon**: es retorno técnico, no mejora de seguridad. No revierte las operaciones posteriores ni restaura un respaldo completo. Tras reversión, coordinar código anterior y verificar lectura, reservas, check-in/out, API y permisos antes de reabrir.

## 5. Protocolo de validación con cinco cuentas reales — preparado, no ejecutado

### Precondiciones obligatorias

Autorización explícita separada para migración y para operaciones/cuentas del protocolo; respaldo y recuperación comprobados; ventana/responsables; hotel de validación autorizado y segundo hotel/empresa para prueba negativa; habitación fuera de operación y datos de prueba acordados. No usar huéspedes ni reservas reales en casos de prueba. No solicitar contraseñas en chat ni crear cuentas/invitaciones sin autorización. El propietario confirma usuarios existentes, membresías activas y módulos; la supervisora deberá tener rol director si se conserva este alcance.

| Puesto | Verificar acceso y acciones |
|---|---|
| Propietario | Equipo del hotel, creación/asignación a personas compatibles, historial completo, revisión de limpieza de otra identidad; no cambiar permisos durante el recorrido |
| Recepción | Reservas/huéspedes y operaciones autorizadas; tarea general de recepción/housekeeping, propia o sin asignar según lista; reportar avería, consultar historial y revisar limpieza de otra persona; rechazo de reparación y tarea general de mantenimiento |
| Supervisora (director) | Equipo, asignación housekeeping, revisión/devolución y motivos, historial; rechazo de aprobar su propia limpieza; registrar que conserva permisos amplios de dirección |
| Camarera | Tareas/Hotel/Habitaciones según módulos, tarea propia del departamento, iniciar/terminar limpieza y reportar avería; no aprobar/devolver, borrar tareas, asignar colegas ni bloquear habitación |
| Mantenimiento | Tareas de mantenimiento e historial autorizado; crear tarea propia, iniciar/reparar avería; sin revisión de limpieza, reserva ni bloqueo de habitación |

Casos, con identidad, hora, hotel, ids de prueba, resultado esperado/obtenido y evidencia sin datos personales:
1. Iniciar sesión en ventana independiente por puesto; comprobar menú, acceso directo y rechazo a módulos retirados. No confundir demo con hotel real. Mensajes no debe aparecer ni abrirse.
2. Propietario/director crea tarea libre con descripción, habitación, departamento, prioridad, fecha, hora y persona compatible; recargar y comprobar asignación. No se ofrece reasignación posterior en este alcance.
3. Rechazar asignado inactivo, de otro hotel, sin Tareas o puesto incompatible; camarera/mantenimiento no asignan a colega. Ejecutar pruebas negativas técnicas solo con soporte autorizado, sin manipular producción libremente.
4. Camarera crea tarea housekeeping, inicia limpieza, recarga y comprueba ejecutor/hora; termina y verifica duración y habitación «a revisar». Segundo clic/concurrencia no duplica inicio/fin/historial.
5. Supervisora distinta aprueba o devuelve con motivo. El mismo ejecutor, aunque sea propietario/recepción/director, no puede aprobarse. Histórico sin actor: no forzar aprobación; registrar bloqueo.
6. Camarera reporta avería; incidencia y tarea aparecen juntas. Mantenimiento inicia, recarga y repara; estado y vínculo concuerdan. Recepción/camarera no reparan.
7. Iniciar/terminar tarea libre: cambia tarea, no estado de limpieza de habitación. Verificar formulario conservado tras error y ausencia de éxito antes de confirmación.
8. En hotel de validación, simular corte de conexión sin afectar red de operación: comprobar error, restaurar red, recargar, reintentar una sola vez y verificar persistencia/historial sin duplicados.
9. Dos sesiones autorizadas sobre el mismo caso: conflicto visible, recarga obligatoria, sin sobrescribir silenciosamente. Suspender ante discrepancia.
10. Sesión sin membresía del hotel B: no listar ni abrir datos B por URL o peticiones autorizadas de prueba. Repetir tras cambio de cuenta y salida/entrada; ninguna mezcla ni guardado cruzado.
11. Consultar historia por puesto: inicio, fin, ejecutor, revisión de otra identidad y avería; no escritura directa de auditoría. Datos históricos siguen presentes.
12. Comprobaciones de no regresión con datos sintéticos autorizados: reserva, huésped, check-in/out y lecturas API existentes. No enviar reservas a canales externos ni activar integraciones.

Aceptar solo con evidencia de los cinco puestos, persistencia tras recarga, negativas de permisos/aislamiento y cero errores críticos. Un caso no ejecutado se registra como pendiente, no como aprobado. Ante pérdida de datos, acceso cruzado, autoaprobación o estados incoherentes: detener piloto y escrituras, conservar evidencia y decidir reversión con responsable.

## 6. Economía: propuesta mínima, no implementada

Lectura actual: las 41 reservas tienen `amount`, ninguna presenta los campos de pago comprobados. No hay prueba de pago, saldo exigible ni cobro verificado. Check-out no acredita cobro.

Propuesta para aprobación separada:
- Conservar importe total de reserva, sin mezclarlo con pagos.
- Registro individual de pago ligado al hotel y reserva: importe positivo en unidad monetaria mínima, moneda, fecha efectiva, método y usuario verificado que lo registró; fecha de registro y referencia opcional.
- Pagos recibidos = suma de registros vigentes; saldo = total menos pagos netos registrados. Mostrar sobrepago como crédito/diferencia, no ocultarlo con saldo cero. Sin registros previos, mostrar «sin registro», no afirmar que nunca se cobró.
- Correcciones por anulación/reverso con motivo y actor, conservando original e historial; no edición destructiva. No guardar números completos de tarjetas ni credenciales de pago.
- Acceso propuesto para propietario/dirección/recepción del hotel; otros puestos sin acceso económico. Idempotencia y guardado confirmado para evitar duplicados.
- Decisiones pendientes: moneda, métodos reales aceptados, responsables y política de devolución/ajustes. No fijar precios ni implementar cobro online, pasarela, conciliación bancaria o caja completa. No condicionar check-out a esta propuesta sin nueva aprobación.

## 7. Archivos y bloqueos

Modificados en P0.2: `docs/pilot-p02-readiness.md` y `roadmap.md`. No se altera ninguno de los 20 archivos funcionales/preparatorios incluidos en af76c0a. Informe de esa versión y SQL existentes se conservaron.

Bloqueos para iniciar piloto: respaldo/recuperación comprobados; tratamiento de históricos; cinco cuentas y hotel/ventana autorizados; aceptación del rol de supervisora y asignación de equipo por dirección/propietario; aprobación explícita del paquete; aplicación coordinada posterior; protocolo real aprobado. Controles GitHub pendientes del propietario: Secret Protection, Push Protection, alertas/actualizaciones de seguridad y reglas de revisión compatibles con la sincronización.

**No se solicita todavía ejecutar producción: el respaldo no está confirmado.** Tras completar precondiciones, solicitar autorización explícita del paquete exacto. Esta entrega no declara terminado el piloto ni los módulos pospuestos del plan maestro.
