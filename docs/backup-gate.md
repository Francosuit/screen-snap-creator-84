# Backup gate obligatorio — Suite Hotel OS

Fecha: 28/12/2026. Referencia funcional solicitada: `af76c0a`. No se retrocede el repositorio ni se modifica la aplicación.

## Estado y bloqueo

**BLOQUEADO: respaldo real no descargado, no inspeccionado y no restaurado.** El propietario confirmó «Todavía no». Las pruebas anteriores con datos sintéticos y la reversión de SQL no demuestran recuperabilidad de datos reales.

Hasta completar toda la evidencia y recibir después autorización explícita: no aplicar SQL ni cambiar permisos en producción, no publicar, no conectar personal real y no iniciar el piloto. Completar el respaldo no autoriza automáticamente ninguna de esas acciones.

## Proveedor y mecanismo

Lovable Cloud proporciona una instantánea diaria de la base (estructura y datos), con conservación de hasta aproximadamente 14 días. No se ha visto el inventario de este proyecto: no se afirma fecha, número de copias ni disponibilidad concreta. El propietario debe consultar **More → Database → Manage → Backups** y registrar el timestamp UTC más reciente. Esta pantalla restaura solamente la misma base en su lugar; no es una prueba aislada y no debe usarse para este gate.

No hay recuperación a cualquier instante entre instantáneas. Una restauración en esa pantalla es permanente: pierde datos posteriores, revierte también el esquema y deja la base indisponible unos minutos. Exportar antes conserva el estado actual de la base, pero no los archivos de Storage.

## Exportación oficial: acción pendiente del propietario

1. Abrir **More → Database → Manage → Settings**.
2. En **Export project data**, elegir **Export data**.
3. En la tarjeta **Database**, pulsar **Export** y **Start export**.
4. Descargar desde el enlace enviado por correo o desde **More → Storage**, donde se guarda la exportación.
5. Guardarla fuera de producción, cifrada y con acceso restringido; nunca en GitHub, enlaces públicos ni carpetas que sirva la aplicación.

El proyecto debe estar en ejecución; una base pausada rechaza la exportación y exportar no la reactiva. Límite documentado: 500 GiB y una exportación cada 24 horas.

La exportación contiene estructura, datos y cuentas con hashes de contraseña. No incluye archivos de Storage, código de funciones, secretos ni configuración de proveedores de acceso/claves API. Descargar archivos de Storage por separado desde **More → Storage** si existen y son necesarios. No se ha comprobado si este proyecto los usa.

No se creará un script pg_dump ni se reconstruirán cuentas consultando auth.users. Las herramientas disponibles no permiten iniciar/descargar la exportación completa ni leer el inventario de copias. No falta una credencial que deba pegarse en el chat: hace falta que el propietario acceda a esas pantallas y descargue el archivo.

## Inspección segura del archivo — pendiente

Registrar sin datos personales: nombre local, fecha UTC, tamaño en bytes y SHA-256. Verificar archivo no vacío, lectura completa y formato real; el formato documentado es archivo comprimido PostgreSQL custom `.backup`, no SQL de texto. Un nombre, tamaño o hash por sí solos no certifican integridad ni recuperación. Comparar el hash tras cualquier transferencia y comprobar que el catálogo del archivo se puede leer con herramientas PostgreSQL compatibles (16 o posteriores).

No subir el archivo a este chat ni a un tercero sin acordar previamente destino privado, audiencia y autorización: contiene información de huéspedes y hashes de contraseñas.

## Restauración aislada — pendiente

Alternativa documentada: un proyecto Supabase independiente propiedad del usuario. Antes de transferir datos reales, el propietario debe autorizar ese destino y asegurar acceso privado, sin aplicación pública, personal real ni integraciones que puedan enviar correos, reservas o solicitudes externas. No se ha provisionado ni autorizado tal destino.

Revisar compatibilidad, roles, extensiones y posibles conflictos con esquemas gestionados antes de restaurar mediante pg_restore. No usar borrado indiscriminado ni restaurar sobre producción. Registrar versiones, opciones utilizadas, salida, errores y advertencias. Reconfigurar proveedores de acceso y claves solo en el destino, sin copiarlas a informes; las sesiones necesitan iniciar sesión de nuevo. Una copia por Remix no sirve: no clona los datos.

Comparar con una línea base de producción tomada solo por lectura y cercana a la exportación, o con escrituras detenidas por autorización: tablas y recuentos exactos, relaciones y huérfanos, índices y restricciones, funciones y disparadores, políticas RLS y permisos efectivos. Verificar reservas/huéspedes/habitaciones/tareas/averías/auditoría, cuentas y acceso entre hoteles; comprobar inicio de sesión sin revelar contraseñas ni hashes. No usar recuentos históricos como prueba del contenido de una exportación futura.

Registrar consistencia y pruebas de la aplicación contra el esquema restaurado en un entorno privado y sin conexiones a producción. Si faltan Storage o ajustes de acceso, dejar esas pruebas pendientes y no declarar recuperación completa.

## Evidencia de aceptación

| Evidencia | Estado |
|---|---|
| Inventario y timestamp UTC consultados por propietario | Pendiente |
| Exportación oficial completa descargada y custodiada | Pendiente |
| Tamaño, formato, SHA-256 y catálogo comprobados | Pendiente |
| Destino privado autorizado y preparado | Pendiente |
| Restauración completada con registro de errores/advertencias | Pendiente |
| Esquema, relaciones, índices, funciones, RLS y datos comparados | Pendiente |
| Consistencia, acceso y aplicación privada comprobados | Pendiente |
| Storage y configuración externa necesarios identificados | Pendiente |
| Revisión del propietario y autorización posterior explícita | Pendiente |

Esta entrega es el procedimiento, no evidencia de un respaldo válido. Detenerse mientras falten la exportación y el destino autorizado. Tras verificar todos los pasos, entregar evidencia sin datos personales y esperar autorización del propietario.

Fuente: https://docs.lovable.dev/features/database-backups
