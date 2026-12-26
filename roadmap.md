# Roadmap

## Fase 2 — cierre aislado solicitado el 26/12/2026
- [x] Recuperar versión y conservar cambios existentes; base inicial `127a5b7`, árbol limpio.
- [ ] Identificar y resolver los tres fallos sin ocultar regresiones.
- [ ] Preparar SQL incremental numerado, sin aplicarlo a producción: integridad de ciclos e historial inmutable en audit_log.
- [ ] Probar concurrencia, rollback, desconexión/reintento, tareas, invitaciones y aislamiento con PostgreSQL local.
- [ ] Verificar recorrido de limpieza y supervisor en pantalla contra datos sintéticos aislados.
- [ ] Verificar exclusiones de entorno sin exponer secretos ni reescribir el historial.
- [ ] Ejecutar suite completa, tipos, revisión de cambios y guardar una versión identificable (no declarar estable si falla).

## Fuera del alcance actual
- SQL de privilegios anon y tareas: conservar probado, no desplegar.
- Producción, hoteles reales y tres administradores de lanzamiento: sin cambios.
- /lanzamiento, Mensajes, planes, cobros, tarifas y OTAs: pospuestos durante la estabilización.
- Correo de invitaciones: espera dominio propio; canales oficiales: esperan acceso externo.
- Plan maestro Suite OS 1.0: avanzar una funcionalidad a la vez, preservando PMS y demo; Quendoo retirado por decisión del usuario.
