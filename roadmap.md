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
- [ ] P0: unificar en una migración 0024, permiso de tareas de limpieza e incidencias (dos borradores alteran la misma política) y probarla.
- [ ] P0: aplicarla con la retirada de privilegios de visitantes — espera autorización de Franco.
- [ ] P0: ocultar o hacer real Mensajes; registro de pagos y saldo al salir — espera decisión de Franco.
- [ ] P0: día completo con una cuenta por puesto en Validación P0.
- [ ] P1: dependencias con avisos, título móvil de Hotel digital, CodeQL/Dependabot/Secret Scanning.

## Fuera del alcance actual
- SQL de privilegios anon y tareas: conservar probado, no desplegar.
- Producción, hoteles reales y tres administradores de lanzamiento: sin cambios.
- /lanzamiento, Mensajes, planes, cobros, tarifas y OTAs: pospuestos durante la estabilización.
- Correo de invitaciones: espera dominio propio; canales oficiales: esperan acceso externo.
- Plan maestro Suite OS 1.0: avanzar una funcionalidad a la vez, preservando PMS y demo; Quendoo retirado por decisión del usuario.
