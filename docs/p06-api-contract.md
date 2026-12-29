# API integral Suite — contrato incremental P0.6

## Fuente única

```text
Hotel / habitaciones: hotel_rooms + hotels (configuración autorizada)
                       ↓
Reserva + transfers → occupancy.ts / suite_room_intervals
                       ↓
Reservas / calendario / availability / catálogo inventory
                       ↓
Ingresos: revenue.ts (una reserva, sin duplicar noches)

Escritura recepción: store → operationChanges → suite_apply_operations
                             [reserva + origen sucio + limpieza] atómico
Escritura externa: handler Suite → inbound → suite_apply_api_reservation
```

No hay segundo PMS, segundo inventario ni proveedor intermediario. Las nuevas rutas no se publicaron y no acreditan una conexión OTA.

## Endpoints implementados

Prefijo `/api/public/suite/{integrationId}`. Todos requieren clave y firma, credencial activa, hotel activo y ámbito de organización. Respuestas sin caché. No exponen datos personales del huésped ni credenciales.

| Método / recurso | Permiso | Parámetros / resultado | Estado |
|---|---|---|---|
| GET `/reservations` | reservations:read | cursor, limit 1–500; reserva sin PII; `roomStays` añadido solo a reservas con traslado | Existente ampliado; handler probado |
| POST `/reservations` | reservations:write | event_id, event_type, booking_revision; Idempotency-Key igual al evento; modificación/cancelación por revisiones existentes | Existente, no sustituido; suite anterior conservada |
| GET `/availability` | availability:read | date YYYY-MM-DD; ocupación completa del PMS, incluidos traslados | Existente; handler probado |
| GET `/catalog/hotel` | availability:read | nombre, dirección, ciudad, categoría, zona, horarios y zonas | Nuevo, v2 firmado; pruebas aisladas |
| GET `/catalog/rooms` | availability:read | cursor, limit 1–100, type, room; habitaciones/categorías/capacidad/equipamiento | Nuevo, v2 firmado; pruebas aisladas |
| GET `/catalog/rates` | availability:read | mismos filtros; tarifa base almacenada, EUR, `stored_room_base`; restricciones null | Nuevo, no confundir con tarifas estacionales |
| GET `/catalog/inventory` | availability:read | date obligatorio y filtros/paginación; disponibilidad compartida completa | Nuevo, v2 firmado; pruebas aisladas |

Categorías son los valores `hotel_rooms.type`: no se crea otro catálogo de categorías que diverja de las habitaciones. Los recursos rates e inventory usan las mismas habitaciones; un filtro no reduce el conjunto de reservas utilizado para comprobar ocupación.

Paginación determinista por número para catálogo y por id para reservas. Lookahead; continúa aunque el servicio devuelva páginas cortas. `pagination = {limit, hasMore, nextCursor}`. Filtros no admitidos, repetidos o inválidos: 400. Nunca se convierte una consulta incompleta en «todo disponible».

## Firma v2 del catálogo

Cabeceras: `Authorization: Bearer <clave real>`, `X-Suite-API-Version: 2`, `X-Suite-Timestamp` (segundos Unix), `X-Suite-Signature-256`.

Mensaje canónico: `v2\nMETHOD\n/path?queryOrdenada\nbody`; query ordenada por clave y serializada con URLSearchParams. GET tiene body vacío. Firma HMAC-SHA256 sobre `timestamp + '.' + mensajeCanónico`, prefijo `sha256=`. Ventana de cinco minutos. Cambiar ruta, método o parámetros invalida la firma. No se publica ninguna clave de ejemplo que parezca real.

Las rutas anteriores conservan v1 por compatibilidad: su GET no liga método/ruta/query y sigue siendo una limitación abierta. La extensión v2 no arregla retroactivamente esa limitación. Migración de clientes v1 requiere contrato y coordinación, no ruptura silenciosa.

## Errores

400 invalid_query / invalid_date / unsupported_api_version; 401 invalid_credentials / invalid_signature; 403 permission_denied / hotel_unavailable; 404 unknown_resource / invalid_integration; 422 invalid_pms_calendar; 429 límite existente; 503 temporary_failure / credential_configuration. Errores internos no exponen datos ni claves.

## Preparación del motor público — arquitectura, no motor publicado

```text
Visitante → interfaz futura → función de Suite para un hotel autorizado
                               ↓
                   catálogo + disponibilidad del PMS
                               ↓
                selección exacta de habitación/categoría
                               ↓
                 validación de huésped y oferta autorizada
                               ↓
          comando atómico existente + idempotencia durable
                               ↓
               read-back → confirmación → comunicación
```

El navegador público no recibe claves Suite ni el identificador de organización como autorización. La cotización debe estar firmada, tener caducidad y respetar reglas comerciales aprobadas. No reservar con un precio que envíe el visitante. Reutilizar disponibilidad, capacidad, segmentos y escritura atómica. La confirmación solo existe después del commit. Reintento con mismo identificador no crea otra reserva.

Pendiente: autorización de publicación de cada hotel, tarifa ofertable y caducidad de oferta, restricciones, protección del alta pública de huéspedes, confirmaciones por correo, política de datos, tratamiento de cancelaciones, habitación exacta frente a cupo por categoría y estrategia de firma v2 para todos los endpoints. No se publica motor, no se habilitan cobros.

## Límites abiertos

- Tarifas por fecha/ocupación, descuentos, restricciones min/max estancia y cierre de ventas no tienen persistencia completa; `restrictions:null` es honesto, no «sin restricciones».
- Disponibilidad carga la ocupación completa como en la API existente: evaluar volumen/agregados antes de escala comercial.
- La reserva externa en estancia iniciada requiere revisión manual; no se permite que un proveedor borre su recorrido.
- Permanecen pendientes mapping/reconciliación, identificadores largos de API, diario+PMS como transacciones separadas y verificación HTTP extremo a extremo de credenciales/ruta publicada. No se declaran corregidos aquí.
