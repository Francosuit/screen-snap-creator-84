# Suite Hotel OS — mapa de conectividad y finalización

## Alcance y evidencia

Revisión del código sobre `9d33f4d`, consultas exclusivamente SELECT de metadatos de Lovable Cloud y listado de nombres de secretos el 01/01/2027. No se enviaron solicitudes firmadas, pruebas de conexión ni datos a proveedores. No se repitieron las suites históricas. Este mapa no acredita conectividad OTA ni lanzamiento.

## Qué tenemos y qué funciona

| Bloque | Situación comprobada | Límite |
| --- | --- | --- |
| PMS | Núcleo existente; informes P0.6 y P0.7-A conservados | No se revalidó el PMS completo en esta revisión |
| API propia | Rutas de reservas GET/POST, disponibilidad GET y catálogo GET; firma, permisos, cifrado AES-GCM, idempotencia y escritura atómica existentes | Validación histórica interna; sin nueva comprobación HTTP productiva |
| BOKKING | Una fila activa en `suite_api_integrations`, permisos de lectura/escritura de reservas y `last_used_at` vacío | Nombre elegido para API Suite; no es adaptador Booking.com ni prueba de conexión |
| Historial API | 12 eventos: pruebas de webhook, reservas creadas/modificadas/canceladas y lecturas; incluye un rechazo y un duplicado | Son registros de la API propia, no prueba OTA; no atribuirlos a BOKKING |
| Entrada de proveedores | `receiveRevision`, `pullBookingFeed`, persistencia atómica, lectura posterior y cursor durable existentes | Cero filas en bookings, revisions y cursors de proveedor |
| Registro OTA | Booking, Expedia y Airbnb registrados sin capacidades ni métodos | Ningún adaptador intercambia datos con un canal |
| Cola de canales | Código para reclamar, procesar y reintentar eventos; SQL en `docs/channel-hub.draft.sql` | Tablas connections/maps/events ausentes de Cloud; no hay ejecución automática acreditada |
| Revenue | Motor y pantalla P0.7-A, cotización compartida con catálogo | `hotel_tariff_plans` ausente de Cloud: cierre solo aislado |
| Panel | `/integraciones`: estados, gestor de API e historial | No usa el hub completo; no permite todavía el recorrido profesional de autorización/mapeo/sincronización |
| Motor público / SaaS | API, catálogo comercial y suscripciones reutilizables | No hay ruta de motor público ni administración global completa en las rutas inspeccionadas |

## Rutas y seguridad

- `/api/public/suite/$integrationId/reservations`: GET lectura, POST eventos de creación/modificación/cancelación; autorización por clave activa, firma, permisos y vinculación hotel/organización.
- `/api/public/suite/$integrationId/availability`: GET de disponibilidad.
- `/api/public/suite/$integrationId/catalog/$resource`: GET hotel, rooms, rates e inventory con firma v2 ligada a método/ruta/query; rates permite cotización P0.7-A cuando exista el esquema.
- `/api/public/channels/$channel`: POST; devuelve canal no habilitado si falta verificación/parseo. Con adaptador futuro verifica firma antes de parsear y encola antes de procesar.
- Las lecturas Suite v1 conservan la limitación documentada de no ligar ruta/query a la firma. No se corrigió ni ocultó: migrar clientes exige compatibilidad y pruebas específicas.
- Secretos listados: existe `SUITE_API_CREDENTIAL_KEY`; no hay nombres de credenciales OTA configurados en el listado. No se leyeron valores. La API propia cifra credenciales; no hay renovación de tokens OTA implementada.
- Los límites de solicitud de la API propia ya existen. No se añadieron limitadores nuevos ni se revisó toda la seguridad efectiva; P0.4 permanece como referencia de correcciones aisladas pendientes de autorización productiva.

## Qué está simulado, incompleto o depende de terceros

El catálogo demo de `/integraciones` es demostración explícita. Los adaptadores vacíos son preparación, no simulación de una conexión. `ProviderRegistry` y `runApiOperation` son utilidades existentes sin repositorio productivo enlazado; no reemplazarlas por memoria. `pushRates`/`pushAvailability` son contratos, no envíos implementados. No existe reconciliación OTA completa ni renovación de tokens, alertas de desconexión o historial global operativo acreditado.

Booking.com, Expedia y Airbnb requieren acceso autorizado y pruebas de intercambio. Se consultaron fuentes oficiales actuales sin usar cuentas del hotel ni enviar datos; detalle abajo. Evaluar un intermediario certificado solo documentalmente: no adoptar Quendoo ni otra dependencia sin nueva decisión expresa.

## Fuentes oficiales y acceso externo — revisión documental

- Booking.com: su portal publica una pausa de nuevas integraciones de proveedores y no admite conexiones directas de establecimientos individuales; estos pueden usar un channel manager. [Portal oficial](https://connect.booking.com/?lang=en). Su documentación describe gestión de disponibilidad, precios y reservas y una propiedad de prueba para desarrolladores autorizados. [Connectivity API](https://developers.booking.com/connectivity/docs). La autenticación documentada utiliza machine accounts y tokens cortos, de una hora; credenciales tradicionales retiradas. [Autenticación](https://developers.booking.com/connectivity/docs/authentication). No tenemos acreditación de acceso de Suite ni prueba de propiedad autorizada; no se implementan llamadas con credenciales inventadas.
- Expedia: el proceso publicado incluye contacto, revisión PCI/acuerdo de licencia, consulta técnica, desarrollo/pruebas/soft launch y puesta en marcha; no admite conexiones individuales de propiedades. [Proceso oficial](https://developers.expediagroup.com/supply/lodging/). Describe Availability & Rates, Reservation Management y Product Management como APIs núcleo. [Documentación](https://connectivityportal.expediagroup.com/documentation/expedia). Autenticación concreta, certificación y pruebas de Suite requieren acceso y contrato; no se verificaron credenciales ni se ejecutó intercambio.
- Airbnb: permite conectar software PMS/channel manager y remite a proveedores y sus instrucciones de conexión. [Ayuda oficial](https://www.airbnb.com/help/article/4300). Publica directorio de software partners, entre ellos Channex. [Directorio](https://www.airbnb.com/software-partners). Sus condiciones gobiernan el acceso a la API por organizaciones. [Condiciones API](https://www.airbnb.com/help/article/3418). Estas fuentes no confirman que acepte a Suite, ni el mecanismo de autenticación concreto, ni que actualmente invite exclusivamente a nuevos proveedores: la afirmación antigua de `CHANNEL_ACCESS` queda pendiente de comprobación y no es evidencia de acceso.

Intermediario inicial: viable como opción documental para estudiar cuando el acceso directo no esté disponible, pero añade dependencia y condiciones comerciales que no se han comprobado. El directorio Airbnb no demuestra certificación equivalente en Booking/Expedia ni autorización para redistribuir sus servicios a clientes de Suite. No se seleccionó proveedor, se contrataron servicios ni se cambió la estrategia propia. Pregunta pendiente al propietario: acceso autorizado que ya tenga su empresa.

## Orden de ejecución y bloqueos

1. Mapa de conectividad: entregado; BOKKING identificado como API propia.
2. Endurecer registro existente: validar que cada capacidad anunciada tiene método; conservar canales deshabilitados. Este es el único incremento de código de esta entrega.
3. Documentación oficial y acceso OTA: investigar antes de escribir endpoints o autenticación; intercambio real bloqueado por acceso/autorización.
4. Hub por hotel: enlazar configuración, correspondencias tarifarias y cola existentes en aislado; falta esquema autorizado y aceptación del recorrido.
5. Motor público sin pagos: cotización del motor existente, confirmación atómica, idempotencia y fuente autorizada por hotel.
6. Administración global/contratación: reutilizar catálogo y suscripciones; separar roles globales, acordar precios y condiciones, finalizar onboarding.
7. Cierre PMS: comprobar únicamente defectos o regresiones demostradas, no reconstruir.
8. Lanzamiento: restauración privada del respaldo, permisos efectivos, aceptación de staging y autorización expresa. Producción y publicación siguen bloqueadas.

## Incremento Fase 2

`createConnectorRegistry` reutiliza `connectors.server.ts`: rechaza canales duplicados, referencias inválidas a secretos, capacidades sin implementación y webhooks sin pareja verificación/parseo. Copia y congela declaraciones. No valida acceso del proveedor ni puede convertir un hotel en conectado. Restricciones y sync.status permanecen no anunciables hasta definir e implementar sus métodos. Las cinco pruebas nuevas son sintéticas y no hacen red ni escrituras; no prueban firmas oficiales, persistencia de la cola ni conectividad externa.

Resultado: `bun run test --maxWorkers=2 src/test/channel-connectors.test.ts`, **5/5 aprobadas**, 01/01/2027 15:01 UTC. Control automático posterior al incremento: `build OK` 15:01:36 UTC. Sin reejecutar suites históricas, navegador ni pruebas productivas. No se declara terminada toda la Fase 2: siguen pendientes credenciales por hotel, renovación, mapeo tarifario completo, envío, reconciliación, alertas y ejecución durable operativa.