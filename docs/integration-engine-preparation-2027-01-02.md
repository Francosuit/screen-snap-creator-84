# Suite — preparación de conectividad externa

## Estado y alcance

Base revisada: `8fa6c98`, rama `main`. Continúa `integration-launch-map-2027-01-01.md`. Revisión de código y fuentes públicas del 02/01/2027, sin consultas ni escrituras en Lovable Cloud, llamadas a canales, cuentas externas, migraciones, publicación o cobros. El mapa anterior conserva sus consultas históricas: no se presentan como una nueva inspección productiva.

**Preparación parcial, no motor terminado.** Ninguna conexión externa real fue validada. Suite sigue siendo PMS y fuente de verdad. Franco confirmó el 02/01/2027 **solo canales directos**: intermediarios únicamente en evaluación documental. No se prepara adaptador de agregador, registra Channex ni reinstala Quendoo.

## Arquitectura objetivo sobre los módulos existentes

```text
Hotel autorizado + organización + entorno
    |
    +-- suite_channel_connections/maps (borrador existente)
    |       binding validado en servidor; no selección de secretos en navegador
    |
    +-- PMS occupancy + tariffs.ts -> ventana comercial calculada
    |       -> prepareDistribution -> connector existente
    |       -> API oficial -> readDistribution -> reconcileDistribution
    |       -> diferencias persistidas / revisión / nuevo envío autorizado
    |
    +-- webhook verificado o feed oficial
            -> cola durable -> receiveRevision -> escritura atómica PMS
            -> read-back -> ACK -> cursor durable

Ruta directa: canal oficial -> ChannelConnector por canal
Ruta opcional intermediada: proveedor autorizado -> traductor -> mismo canal/PMS
                          (sin implementación ni adopción en esta entrega)
```

El canal de venta y el proveedor de transporte no son la misma identidad. Una futura ruta intermediada debe guardar proveedor, propiedad del intermediario, canal de origen y propiedad OTA por separado, conservando organización/hotel/entorno. No basta añadir `channex` a `CHANNELS`: perdería el origen comercial y rompería las claves de deduplicación. No crear un segundo motor de reservas ni usar `ProviderRegistry` con repositorios en memoria.

## Incremento implementado

- Registro existente conservado. `ChannelConnector` admite métodos opcionales `pushRestrictions` y `readDistribution`; solo permite anunciar sus capacidades cuando existen métodos. Los tres conectores reales siguen vacíos.
- `outbound.ts`: contratos acotados de correspondencias de tipología y plan tarifario a códigos externos. Comprueba organización/hotel, destinos completos, códigos no ambiguos, días únicos e inventario consistente entre tarifas de la misma habitación-noche.
- Preparación comercial pura: copia importes enteros en céntimos, moneda, disponibilidad y restricciones explícitas. No calcula precios, inventa límites, suma habitaciones, reserva inventario ni cambia reservas. La ventana debe llegar ya calculada por PMS/Revenue.
- Reconciliación pura: distingue día remoto ausente, inesperado y campos diferentes; rechaza otra propiedad, hotel, organización, canal o entorno. La entrada debe ser una ventana completa de máximo 500 filas; una página parcial no constituye evidencia de reconciliación.
- El contrato heredado `pushRates.amount` se conserva por compatibilidad: su unidad y moneda deben definirse con cada API oficial antes de usarlo. No hay emisor nuevo ni llamadas remotas.
- Se corrige el texto de acceso Airbnb en `channel-hub.ts`: las fuentes no justifican afirmar que toda solicitud nueva esté prohibida.

## Matriz de proveedores y requisitos

| Proveedor | Evidencia pública consultada | Pendientes para Suite | Decisión actual |
| --- | --- | --- | --- |
| Booking.com directo | Portal mantiene pausa de nuevos proveedores y no acepta conexiones directas de hoteles individuales | Acreditación existente o reapertura, machine account autorizada, propiedad de prueba, permisos y certificación | Adaptador deshabilitado |
| Airbnb directo | Programa Preferred/Preferred+ evalúa requisitos técnicos, integración y rendimiento; directorio incluye Channex | Confirmar proceso y admisión de Suite, documentación contractual, acceso y listado de prueba | No afirmar rechazo universal ni confundir Preferred con acceso concedido |
| Expedia Group directo | Contacto, revisión PCI/licencia, consulta técnica, desarrollo, pruebas y soft launch; no conexión individual | Alta de Connectivity Partner, acuerdo, documentación y credenciales de prueba, certificación | Adaptador deshabilitado |
| Channex, solo estudio | API documentada, staging y certificación; disponibilidad/tarifas/restricciones y reservas; cobertura comercial publicada para Booking, Airbnb, Expedia | Requeriría nueva autorización del propietario antes de cuenta, clave, contrato o desarrollo | Solo evaluación; adaptador excluido por decisión expresa |
| Otros agregadores | No se ha seleccionado ni investigado otro proveedor concreto | Comparar documentación oficial, canales/funciones, derechos de reventa, coste total, sandbox y salida contractual antes de seleccionarlo | Sin afirmaciones de cobertura o autorización |

Fuentes oficiales:

- [Booking Connectivity Portal](https://connect.booking.com/) y [autenticación](https://developers.booking.com/connectivity/docs/authentication) referenciada en el mapa anterior; no se revalida aquí su implementación.
- [Airbnb programa 2025](https://news.airbnb.com/announcing-our-2025-preferred-software-partners) y [directorio actual](https://www.airbnb.com/software-partners). No acreditan solicitud ni certificación de Suite.
- [Expedia proceso Connectivity Partner](https://developers.expediagroup.com/supply/lodging/).
- [Channex inicio de integración](https://channex.io/start-integration), [PMS Guide](https://docs.channex.io/guides/pms-integration-guide), [documentación](https://docs.channex.io/), [reservas/revisiones](https://docs.channex.io/api-v.1-documentation/bookings-collection), [webhooks](https://docs.channex.io/api-v.1-documentation/webhook-collection), [firma HMAC](https://docs.channex.io/api-v.1-documentation/webhook-collection/hmac-signing), [precios](https://channex.io/pricing).

Channex publica USD 130/mes por cuenta incluso con cero propiedades activas, USD 7/hotel conectado/mes y USD 0,50/unidad vacacional/mes antes de descuentos y sin IVA; staging/certificación publicados gratuitos, cancelación con aviso de 30 días. Son condiciones del proveedor consultadas, **no precios de Suite ni contratación aceptada**. Confirmar contrato vigente, cobertura y extras antes de decidir. No se ha evaluado tratamiento de datos, residencia, DPA ni cumplimiento de seguridad del proveedor; revisar documentación contractual antes de enviar datos.

## Recepción, credenciales y seguridad

Reutilizar `receiveRevision`, `pullBookingFeed`, `supabaseInboundStore`, `processChannelEvents` y las operaciones atómicas existentes. No repetir las pruebas históricas como si fueran conexión real. Un traductor futuro debe resolver identificadores/revisiones no numéricos mediante correspondencia durable, sin fabricar secuencias ni usar memoria; además validar canal de origen, moneda, capacidad y reservas multihabitación según el contrato PMS. Los ACK se envían después del guardado/read-back, nunca al recibir meramente un webhook.

El webhook actual de canales verifica cuerpo crudo antes de parsearlo cuando existe conector. Channex documenta firma HMAC sobre timestamp/cuerpo crudo y rotación con varias firmas: no asumir que la firma Suite sea el protocolo de Channex ni habilitar webhooks sin verificar. Este protocolo no se implementa en esta entrega porque el intermediario no está autorizado.

La API propia ya usa AES-GCM en `suite-api-crypto.server.ts`. No constituye un almacén OTA terminado: falta resolución hotel/proveedor/entorno, referencias gestionadas, permisos server-only y rotación sin exponer valores. Credenciales nuevas solo por el flujo seguro, nunca formularios frontend, fixtures con claves reales ni logs. No se solicitaron ni listaron secretos en esta revisión.

Pendientes externos: acreditación partner por proveedor, acceso a documentación/sandbox, propiedades de prueba autorizadas, permisos comerciales de cada canal, mecanismo de autenticación vigente, claves de prueba y de firma/rotación si aplica. Pendientes internos: almacén/resolución de credenciales autorizado, esquema y reversión revisados, respaldo restaurado y autorización posterior para cualquier despliegue real.

## Pantalla por hotel y cambios mínimos restantes

Conservar `/integraciones`, `IntegrationConsole`, `ApiManager` e `InboundPanel`. La pantalla actual comprueba estados; no implementa aún conectar/mapear/probar/supervisar el hub completo.

Recorrido preparado, no implementado:

1. Seleccionar hotel autorizado. Lectura de `getChannelHub` usando la identidad verificada; mostrar error explícito si falta esquema, nunca un vacío como éxito.
2. Seleccionar canal y, solo si se aprueba, ruta directa o proveedor intermediario. Mostrar autorización pendiente y entorno visible, sin marcar conectado.
3. Asociar propiedad desde listado oficial autorizado; sin alta remota de hoteles reales. El `connectChannel` existente fuerza `production`: **no llamarlo en validación aislada**. Antes del recorrido debe recibir un entorno permitido y verificado en servidor, no un selector que habilite producción.
4. Mapear habitación/tipología e identificar el plan tarifario real: el borrador `suite_channel_maps` vincula tarifas solo a tipologías; falta referencia al plan P0.7 y versionado. Preparar ampliación/reversión aislada antes de guardar estos datos desde UI.
5. Preparar ventana PMS/Revenue, comprobar correspondencias y mostrar validaciones, sin envío automático.
6. Probar exclusivamente propiedad externa de prueba autorizada cuando haya credenciales y acceso. Registrar respuesta/read-back real y su entorno. Un test interno nunca escribe `verified_at`.
7. Supervisar estados durables, última sincronización, diferencias, intentos y errores seguros; reintentar desde la cola existente. No mostrar payloads de huéspedes ni mensajes remotos crudos.

No se enlaza todavía esta pantalla a las funciones del hub: esquema no desplegado según evidencia histórica y sin autorización para desplegarlo. Tampoco se añade una pantalla fingida con botones que anuncien éxito.

## Envío, reintentos y alertas pendientes

No hay emisor durable de disponibilidad/tarifas/restricciones ni lectura remota enlazados. La preparación nueva no es un envío. Añadir en el esquema existente un outbox con claim/lease/version por binding y ventana; diario antes de enviar, clave idempotente cuando el proveedor la soporte y read-back ante resultado incierto. No reintentar ciegamente operaciones remotas no idempotentes; nunca imponer tarifas remotas al PMS automáticamente.

La cola de entrada existente tiene backoff 60/300/1800/7200/43200 segundos y parada terminal. Falta fijar política por proveedor, proceso durable programado, alertas y destino autorizado para notificaciones. El guardado de resultados debe comprobar lease/attempt y binding vigente: el borrador `suite_finish_channel_event` solo usa id/status y actualiza conexión por hotel/canal; no acredita protección contra un trabajador antiguo tras reconexión. Revisar esto en aislado antes de habilitar procesamiento. No se despliega el borrador tal como está.

Logs futuros solo metadatos seguros (binding, correlación, código interno, intento, resultado); ninguna clave, huésped, tarjeta ni payload. Alertas ante credenciales vencidas, eventos terminales y divergencia persistente, sin destinos inventados.

## Validación y entrega

Comando reproducible: `bun run test --maxWorkers=2 src/test/distribution-preparation.test.ts`.

Solo pruebas nuevas de preparación pura: correspondencias exactas, céntimos/restricciones conservados, aislamiento de hotel/organización, destinos ausentes/ambiguos, validación de días/inventario, divergencias y separación de propiedad/canal/entorno, capacidades con métodos. No red, PostgreSQL, navegador ni tráfico externo. No se repiten las cinco pruebas históricas del registro.

El primer intento detectó un bloqueo de esquema: Zod no permite `omit` sobre un objeto con refinamientos. Se separan los campos base del refinamiento final sin eliminar validaciones. Ejecución final del 02/01/2027 10:31 UTC: **8/8 aprobadas**, ningún test omitido. Control automático posterior al código corregido: **build OK**, 10:31:17 UTC. `git diff --check` sin errores. No se ejecutó build manual ni navegador porque no se altera el recorrido visual ni se habilita persistencia; no hay validación PostgreSQL nueva. El commit de esta entrega se confirma en el mensaje final, después de guardarlo.

Para declarar el motor terminado siguen siendo obligatorios: acceso directo externo, adaptador oficial funcional, persistencia/seguridad de hub, ventana PMS real enlazada, emisor/read-back durable, pantalla completa, pruebas aisladas de persistencia y **al menos una conexión externa de prueba real validada**. No iniciar hoteles reales, cobros o publicación.