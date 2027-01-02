# Roadmap

## Integration Engine — preparación 02/01/2027
- [x] Auditar y conservar registro, entrada idempotente, cifrado y panel existentes; documentar brechas concretas sin repetir suites históricas.
- [x] Ampliar contrato existente para restricciones/read-back y preparar correspondencias comerciales y reconciliación pura, sin red ni escritura.
- [x] Matriz oficial, arquitectura objetivo, credenciales pendientes y recorrido por hotel documentados en `docs/integration-engine-preparation-2027-01-02.md`.
- [x] Ocho pruebas nuevas aprobadas, control automático build OK y diff sin errores; entrega preparada para commit confirmado al cierre.
- [x] Decisión del propietario: solo canales directos; intermediarios únicamente en evaluación documental, sin adaptador.
- [ ] Adaptadores oficiales, credenciales y conexión externa de prueba: esperan acceso y autorizaciones del proveedor/propietario.
- [ ] Hub persistido, outbox, renovación, alertas y pantalla completa: requieren binding/autenticación oficiales y esquema/seguridad aislados; no desplegar borrador existente sin revisión.
- [ ] Producción/piloto/publicación: continúan bloqueados por respaldo restaurado y autorización posterior.

## Misión maestra comercial — 01/01/2027
- [x] Fase 1: mapa de conectividad existente y BOKKING identificado como API propia; solo lectura de metadatos, sin pruebas productivas.
- [x] Fase 2, incremento 1: registro existente validado, capacidades sin implementación rechazadas; 5/5 pruebas nuevas y tipos correctos. Sin otro motor ni canales activos.
- [ ] Fase 2 restante: credenciales por hotel, renovación, correspondencias tarifarias, envío, reconciliación y ejecución durable; reutilizar lo existente.
- [x] Fase 3, revisión documental inicial: fuentes oficiales Booking/Expedia/Airbnb y bloqueos recogidos en `docs/integration-launch-map-2027-01-01.md`; no hay intercambio OTA probado.
- [ ] Fases 3–4 restantes: acceso autorizado (pregunta pendiente), adaptadores reales y hub completo en aislado. Sin conexiones reales ni migraciones productivas.
- [ ] Fases 5–7: motor público sin pagos, administración global/contratación y aceptación PMS incremental; no reconstruir lo existente.
- [ ] Fase 8: staging, respaldo restaurado y autorización expresa antes de producción. Precios/condiciones y accesos externos pendientes.

## P0.7 — base `d648a4b`, entrega incremental solo aislada
- [x] P0.7-A: planes tarifarios, temporadas por tipo/habitación, restricciones y cotización única PMS/API, sin modificar reservas existentes; cierre técnico en aislado.
- [x] 11/11 pendientes aprobadas en PostgreSQL 18.7 desechable; 43 anteriores conservadas sin repetir (54/54 acumuladas). Dos regresiones API nuevas aprobadas; Control con rechazo/reintento/recarga, cotización y cierres verificado.
- [x] SQL 0027 y reversión preparados y probados; informe de cierre, evidencia y script de navegador conservados. Tipos y compilación final correctos; commit descriptivo.
- [x] Revisión definitiva 01/01/2027: diff de 16 archivos confrontado con informe y recorrido; cambios funcionales ya guardados en `e8fa611`, `93af325` y `404353f`. Sin repetir pruebas ni intervenir en producción; cierre documental separado.
- [ ] Siguiente bloque: motor público y confirmación atómica con tarifa vigente; no publicarlo ni conectar pagos.
- [ ] Bloques posteriores: administración global y contratación reutilizando catálogo/suscripciones; precios y condiciones comerciales pendientes del propietario.
- [ ] Producción/piloto: bloqueados por respaldo restaurado y autorización; no ejecutar migraciones reales, OTAs ni cobros.

## P0.6 — base `c2d2de3`, solo aislado
- [x] Traslados con historial, ocupación compartida, permisos, limpieza y guardado atómico; SQL 0026 y reversión solo local.
- [x] Alta confirmada de hoteles reutilizando sincronización y límites existentes; rechazo/reintento/recarga probados.
- [x] Catálogo API v2 firmado, contrato, arquitectura del motor y mapa SaaS/dashboard; tarifas base y restricciones desconocidas explícitas.
- [x] 435/435 (398 anteriores + 37), 48 archivos; concurrencia, reversión y navegador aislado aprobados; informe preparado. Tipos y compilación de producción aprobados; commit identificable de esta entrega.
- [ ] Producción/piloto: bloqueados por respaldo restaurado y autorización posterior.

## P0.5 — cierre funcional y preparación comercial, base `fc76304`
- [x] Revisar integración PMS/operación, API, SaaS y paneles sin repetir la auditoría de seguridad.
- [x] Corregir lectura API truncada y hotel archivado, céntimos en edición/ampliación y capacidad manual; añadir 13 regresiones sin reconstruir módulos.
- [x] Validar 398/398 (las 385 anteriores + 13), 45 archivos, PostgreSQL desechable; tipos y navegador de recepción con rechazo/reintento/recarga. Compilación de producción verificada.
- [x] Entregar mapa funcional, arquitectura API, propuesta económica no implementada y roadmap comercial en `docs/p05-functional-report.md`.
- [ ] Producción y piloto: bloqueados por respaldo restaurado y autorización posterior; no intervenir en P0.5.
- [x] Traslados en curso: resueltos y probados en aislado en P0.6; Franco confirmó conservar importe.
- [ ] SaaS: requiere catálogo/precios/flujo comercial aprobados; no implementar cobros ahora. API integral y canales requieren contrato versionado y accesos oficiales.

## P0.4 — cierre de seguridad exclusivamente aislado
- [x] Reproducir y cubrir las 22 advertencias con PostgreSQL local, conservando las 341 pruebas: 385/385 aprobadas, 44 archivos.
- [x] Preparar aislamiento de hoteles archivados, lectura por puesto, invitaciones, estancias cerradas y límites del catálogo sin reglas comerciales nuevas.
- [x] Verificar el paquete de limpieza existente y corregir únicamente las brechas reproducidas.
- [x] Revisar confirmaciones de persistencia, reintentos y eventos API pendientes.
- [x] Entregar matriz de 22 avisos, propuesta económica sin restricciones arbitrarias y commit identificable.
- [ ] Intervención productiva: bloqueada por respaldo restaurado y autorización posterior; no ejecutar en P0.4.

- [ ] Política de descuentos/gratuidades: propuesta entregada, espera definición y autorización del propietario; no imponer topes arbitrarios.

## P0.2 — preparación del piloto, base `af76c0a`
- [x] Revisar paquete exacto contra esquema/permisos reales solo por lectura, sin alterar funcionalidades.
- [x] Revalidar 341/341 pruebas, navegador de cinco puestos y paquete completo/reversión en PostgreSQL desechable.
- [x] Confirmar CI/CodeQL exitosos sobre af76c0a; documentar GitHub sin protección main/rulesets, alertas y protección de secretos desactivadas.
- [x] Entregar SQL exacto, impacto, protocolo de cuentas reales y propuesta económica sin implementar pagos.
- [ ] Backup gate obligatorio: exportación oficial descargada, inspección y restauración privada verificadas — propietario confirmó «Todavía no»; procedimiento en `docs/backup-gate.md`. No SQL, permisos reales, publicación, personal ni piloto hasta evidencia completa y autorización posterior.
- [ ] Acordar tratamiento de 14 limpiezas históricas sin inicio auditado y límites de supervisora/asignación de equipo.
- [ ] Autorizar ventana, cuentas y hotel del piloto y paquete exacto — producción detenida hasta completar precondiciones.

## Revisión controlada P0 — 28/12/2026, base `0d0e001`
- [x] Preparar separación ejecutor/revisor y tareas libres con asignación por hotel, puesto y módulos; no hay nuevo rol de gobernanta.
- [x] Revisar registro económico: 41 reservas con total; ninguna con pagos registrados. No inventar saldo ni estado cobrado.
- [x] Mantener Mensajes solo en demo.
- [x] Verificar GitHub: CI/CodeQL y Dependabot exitosos sobre `0d0e001`; Secret Scanning y push protection desactivados.
- [x] Suite 341/341, tipos y compilación correctos; navegador por cinco puestos aislados, SQL completo y reversión probada. Respaldo real no ejecutado: procedimiento documentado para autorización futura.
- [ ] Activar Secret Scanning y push protection — requiere decisión y acción del propietario en GitHub.
- [ ] Ejecutar validación con cuentas reales — bloqueada hasta revisión del paquete, respaldo y autorización explícita; no ejecutar ahora.

## Fase 2 — cierre aislado solicitado el 26/12/2026
- [x] Recuperar versión y conservar cambios existentes; base inicial `127a5b7`, árbol limpio.
- [x] Identificar y resolver los tres fallos sin ocultar regresiones.
- [x] Preparar SQL incremental numerado, sin aplicarlo a producción: integridad de ciclos e historial inmutable en audit_log.
- [x] Probar concurrencia, rollback, desconexión/reintento, tareas, invitaciones y aislamiento con PostgreSQL local.
- [x] Verificar recorrido de limpieza y supervisor en pantalla contra datos sintéticos aislados.
- [x] Verificar exclusiones de entorno sin exponer secretos ni reescribir el historial.
- [x] Ejecutar suite completa, tipos, revisión de cambios y guardar una versión identificable (no declarar estable si falla).

## Cierre del producto — auditoría del 28/12/2026 (solo lectura, 318/318 en aislado)
- [x] P0: permisos de limpieza, averías e historial unificados en `docs/0024_operations_permissions.draft.sql` y probados (326/326 y navegador).
- [x] P0: Mensajes oculto en hoteles reales; el código y la demo se conservan.
- [ ] P0: aplicar 0024 a la base real, junto con la retirada de privilegios de visitantes — espera autorización de Franco. Hasta entonces limpieza no puede reportar averías.
- [ ] P0: día completo con una cuenta real por puesto en Validación P0 (tras aplicar 0024).
- [ ] P1: registro mínimo de pagos por reserva (total, cobrado, saldo) — propuesto; el piloto va sin caja.
- [x] P1: pantalla para crear tareas libres por habitación y asignarlas a una persona; validación nueva en aislado.
- [x] P1: dependencias con avisos actualizadas; CI, CodeQL y Dependabot preparados en `.github/`.
- [x] P1: comprobar ejecuciones reales de CI, CodeQL y Dependabot en GitHub. Secret Scanning sigue pendiente del propietario.
- [ ] P1: título móvil de Hotel digital.

## Fuera del alcance actual
- SQL de privilegios anon y tareas: conservar probado, no desplegar.
- Producción, hoteles reales y tres administradores de lanzamiento: sin cambios.
- /lanzamiento, Mensajes, planes, cobros y OTAs: pospuestos durante la estabilización. Tarifas P0.7-A cerradas únicamente en aislado; despliegue real pendiente.
- Correo de invitaciones: espera dominio propio; canales oficiales: esperan acceso externo.
- Plan maestro Suite OS 1.0: avanzar una funcionalidad a la vez, preservando PMS y demo; Quendoo retirado por decisión del usuario.
