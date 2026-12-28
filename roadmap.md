# Roadmap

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
- [ ] P1: pantalla para crear y asignar tareas a una persona (la base ya lo permite a dirección y recepción).
- [x] P1: dependencias con avisos actualizadas; CI, CodeQL y Dependabot preparados en `.github/`.
- [ ] P1: comprobar la primera ejecución en GitHub y activar Secret Scanning (ajustes del propietario).
- [ ] P1: título móvil de Hotel digital.

## Fuera del alcance actual
- SQL de privilegios anon y tareas: conservar probado, no desplegar.
- Producción, hoteles reales y tres administradores de lanzamiento: sin cambios.
- /lanzamiento, Mensajes, planes, cobros, tarifas y OTAs: pospuestos durante la estabilización.
- Correo de invitaciones: espera dominio propio; canales oficiales: esperan acceso externo.
- Plan maestro Suite OS 1.0: avanzar una funcionalidad a la vez, preservando PMS y demo; Quendoo retirado por decisión del usuario.
