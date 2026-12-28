// Tablero de lanzamiento: catálogo de funcionalidades y reglas puras de estado.
// El estado base de cada elemento es lo verificado en BASELINE_DATE; a partir de ahí manda el historial guardado.
export type LaunchStatus = "green" | "yellow" | "red";
export type LaunchKind = "status" | "test" | "note" | "block" | "unblock";
export interface LaunchItem {
  key: string; block: number; name: string; desc: string; base: LaunchStatus;
  deps: string; files: string[]; evidence: string; next: string; owner: string; external?: true;
}
export interface LaunchEvent {
  id: number; itemKey: string; kind: LaunchKind; status: LaunchStatus | null; passed: boolean | null;
  body: string; nextAction: string | null; actorName: string; at: string;
}
export const BASELINE_DATE = "2026-12-24";
export const STATUS_LABEL: Record<LaunchStatus, string> = { green: "Verde", yellow: "Amarillo", red: "Rojo" };
export const LAUNCH_BLOCKS = [
  { n: 1, name: "Operación diaria", goal: "Una persona puede hacer su trabajo diario sin errores de permisos ni pérdida de información.", launch: true },
  { n: 2, name: "Cuentas, planes y límites", goal: "Límites y planes aplicados en la base y visibles en Configuración. Sin cobros reales.", launch: true },
  { n: 3, name: "Motor central de APIs y canales", goal: "Distinguir lo preparado de lo realmente conectado, con eventos, errores y reintentos visibles.", launch: true },
  { n: 4, name: "Preparación comercial", goal: "Precios, cobros de prueba, dominio y correo listos. Sin Stripe en producción.", launch: true },
  { n: 5, name: "Evolución postlanzamiento", goal: "No bloquea el lanzamiento del PMS operativo.", launch: false },
] as const;

const DEV = "Franco (desarrollo)", VAL = "Juan (validación)", BIZ = "Franco y Juan (decisión)", EXT = "Tercero";
const GUARD = "drizzle/migrations/0023_housekeeping_cycle_guard.sql", PILOT = "docs/internal-messages.draft.sql", OPS = "docs/0024_operations_permissions.draft.sql";
const LIMITS = "docs/suite-plan-limits.draft.sql", HUB = "docs/channel-hub.draft.sql";
const it = (key: string, block: number, name: string, base: LaunchStatus, desc: string, evidence: string, next: string, owner: string, deps: string, files: string[], external?: true): LaunchItem =>
  ({ key, block, name, desc, base, deps, files, evidence, next, owner, ...(external ? { external } : {}) });

export const LAUNCH_ITEMS: LaunchItem[] = [
  // Bloque 1
  it("hk-start", 1, "Inicio de limpieza con cuenta real", "yellow", "Una camarera de pisos empieza una limpieza en un hotel real.", "Arreglo aplicado a la base real el 24/12/2026 tras comprobar que solo amplía los datos permitidos. Sin prueba con cuenta real.", "Probar «Empezar limpieza» con una cuenta de limpieza en Validación P0.", VAL, "Empezar sin tarea asignada depende de «Permisos de camareras de pisos».", [GUARD, "src/lib/suite/store.tsx"]),
  it("hk-finish", 1, "Finalización de limpieza con cuenta real", "yellow", "Una camarera termina la limpieza y queda a revisar con su duración.", "Arreglo aplicado a la base real el 24/12/2026. Sin prueba con cuenta real.", "Probar «Terminar» y la revisión con cuentas de limpieza y recepción.", VAL, "Ninguna.", [GUARD, "src/components/suite/CleaningTimer.tsx"]),
  it("hk-perms", 1, "Permisos de camareras de pisos", "yellow", "Limpieza puede crear su tarea al empezar sin asignación y al devolverse una revisión.", "Cambio consolidado probado el 28/12/2026 en base aislada y navegador. No aplicado a la base real.", "Aplicar el cambio consolidado cuando Franco lo autorice.", DEV, "Autorización para ampliar el permiso.", [OPS, "src/test/launch-flow.integration.test.ts"]),
  it("hk-incidents", 1, "Incidencias desde limpieza", "yellow", "Limpieza reporta una avería y se crea la tarea de mantenimiento.", "Reporte, reparación y cierre probados el 28/12/2026 en base aislada y navegador. No aplicado ni probado con cuenta real.", "Aplicar junto con los permisos y probar con cuenta de limpieza.", DEV, "«Permisos de camareras de pisos».", [OPS, "src/routes/tareas.tsx"]),
  it("task-assign", 1, "Asignación de tareas", "yellow", "Dirección y recepción crean y asignan tareas guardadas por hotel.", "Guardado compartido cubierto por pruebas automáticas. Sin prueba por puesto en hotel real.", "Probar la asignación con cuentas de recepción y dirección.", VAL, "Ninguna.", ["src/routes/tareas.tsx", "src/lib/suite/operations.ts"]),
  it("msg-internal", 1, "Comunicación interna entre departamentos", "red", "Pantalla Mensajes con avisos reales entre puestos.", "Contenido de ejemplo, visible solo en la demo; oculta en hoteles reales. No hay bandeja real.", "Construir la bandeja real cuando los mensajes estén guardados en la base.", DEV, "«Mensajes persistidos en base de datos».", ["src/routes/mensajes.tsx"]),
  it("msg-db", 1, "Mensajes persistidos en base de datos", "yellow", "Mensajes guardados, inmutables y visibles solo para el hotel y el departamento destinatario.", "Estructura preparada en borrador. No aplicada.", "Pedir autorización y aplicar la estructura de mensajes.", DEV, "Autorización de la migración.", [PILOT]),
  it("ops-history", 1, "Historial de operaciones", "yellow", "Registro de quién cambió qué en cada hotel.", "La base registra los cambios automáticamente (audit_log). No hay pantalla de consulta.", "Añadir la consulta del historial para dirección.", DEV, "Ninguna.", ["drizzle/migrations/0010_shared_hotel_operations.sql"]),
  it("role-tests", 1, "Pruebas desde cuentas reales de cada rol", "red", "Recorrido completo con una cuenta real por puesto.", "No realizadas.", "Crear una cuenta por puesto en Validación P0 y recorrer el día completo.", VAL, "Correo de invitaciones o enlaces entregados a mano.", ["src/test/launch-flow.integration.test.ts"]),
  // Bloque 2
  it("lim-hotels", 2, "Límites de hoteles", "yellow", "El plan limita cuántos hoteles tiene una empresa.", "Probado en base aislada. No aplicado a la base real.", "Aplicar el borrador de límites (ya autorizado).", DEV, "Ninguna.", [LIMITS, "src/test/plan-limits.integration.test.ts"]),
  it("lim-rooms", 2, "Límites de habitaciones", "yellow", "El plan limita las habitaciones totales.", "Probado en base aislada. No aplicado.", "Aplicar el borrador de límites.", DEV, "Ninguna.", [LIMITS]),
  it("lim-users", 2, "Límites de usuarios", "yellow", "El plan limita las personas con acceso.", "Probado en base aislada. No aplicado.", "Aplicar el borrador de límites.", DEV, "Ninguna.", [LIMITS]),
  it("plan-business", 2, "Plan Business", "yellow", "Cuarto plan entre Professional y Enterprise.", "Definido en el borrador con 10 hoteles, 400 habitaciones y 100 usuarios, cifras sin confirmar.", "Confirmar los límites de Business y aplicar.", BIZ, "Decisión sobre los límites.", [LIMITS, "src/lib/suite/plans.ts"]),
  it("trial-30", 2, "Prueba gratuita de 30 días", "yellow", "Al elegir plan empieza una prueba de 30 días que no se reinicia.", "Probado en base aislada. No aplicado.", "Aplicar con el borrador de límites.", DEV, "Ninguna.", [LIMITS]),
  it("lim-backend", 2, "Validación de límites en backend", "yellow", "La base rechaza el hotel, habitación o usuario que excede el plan.", "Probado en base aislada. Hoy los hoteles reales no tienen límites.", "Aplicar y repetir la prueba contra la base real con datos de prueba.", DEV, "Ninguna.", [LIMITS, "src/test/plan-limits.integration.test.ts"]),
  it("plan-tab", 2, "Pestaña Plan en Configuración", "red", "Ver el plan, su uso y cambiarlo.", "No construida.", "Construirla tras aplicar los límites.", DEV, "Límites aplicados.", ["src/routes/configuracion.tsx"]),
  it("sub-status", 2, "Estado de suscripción", "yellow", "Estado por empresa con historial.", "Tablas en la base real, con 0 suscripciones y sin pantalla.", "Mostrar el estado en la pestaña Plan.", DEV, "«Pestaña Plan».", ["drizzle/migrations/0015_suite_subscriptions.sql"]),
  it("contract-ux", 2, "Experiencia de contratación preparada", "red", "Elegir, cambiar y cancelar plan desde la aplicación.", "Solo existen las funciones en borrador.", "Diseñarla dentro de la pestaña Plan.", DEV, "«Pestaña Plan» y precios.", [LIMITS]),
  // Bloque 3
  it("api-own", 3, "API propia de SUITE", "green", "Entrada y consulta de reservas con clave y firma por hotel.", "Validada el 28/11/2026 contra el servidor real: lecturas correctas y rechazo de claves, firmas y fechas inválidas.", "Mantener; repetir tras cada cambio en la API.", DEV, "Ninguna.", ["src/lib/suite/api/suite-api.server.ts", "src/routes/api/public/suite/$integrationId/reservations.ts"]),
  it("conn-hotel", 3, "Conexiones por establecimiento", "yellow", "Cada hotel tiene sus propias conexiones con canales.", "Las credenciales de la API propia ya son por hotel. El centro de canales está en borrador.", "Aplicar el centro de canales tras cerrar los bloques 1 y 2.", DEV, "Autorización de la migración.", [HUB, "src/lib/suite/api/channel-hub.ts"]),
  it("providers-id", 3, "Identificación de proveedores", "yellow", "Catálogo de canales y origen de cada reserva.", "Catálogo y pruebas automáticas. Ningún canal ha dado acceso.", "Mostrar el estado real de cada canal en el panel.", DEV, "Ninguna.", ["src/lib/suite/api/distribution.ts"]),
  it("room-map", 3, "Mapeo de habitaciones", "green", "Correspondencia exacta entre códigos externos y habitaciones.", "Validado con reservas firmadas reales en Validación P0 (API propia).", "Extender el mapeo a canales con el centro de canales.", DEV, "Ninguna.", ["drizzle/migrations/0012_suite_own_api_integrations.sql"]),
  it("inbound", 3, "Recepción de reservas", "green", "Una reserva externa entra con huésped y habitación de una sola vez.", "Alta firmada validada en Validación P0.", "Mantener.", DEV, "Ninguna.", ["src/lib/suite/api/inbound.ts"]),
  it("inbound-mod", 3, "Modificaciones", "green", "Una modificación externa actualiza la reserva existente.", "Validada con modificación firmada real.", "Mantener.", DEV, "Ninguna.", ["src/lib/suite/api/inbound.ts"]),
  it("inbound-cancel", 3, "Cancelaciones", "green", "Una cancelación externa libera la habitación.", "Validada con cancelación firmada real.", "Mantener.", DEV, "Ninguna.", ["src/lib/suite/api/inbound.ts"]),
  it("idempotency", 3, "Idempotencia", "green", "El mismo evento repetido no duplica la reserva.", "Validada con reenvío del mismo evento.", "Mantener.", DEV, "Ninguna.", ["drizzle/migrations/0012_suite_own_api_integrations.sql"]),
  it("event-log", 3, "Registro de eventos", "green", "Cada evento recibido queda guardado con su resultado.", "Los eventos de la validación real quedaron guardados y se ven en Integraciones.", "Mantener.", DEV, "Ninguna.", ["src/components/suite/InboundPanel.tsx"]),
  it("error-queue", 3, "Cola de errores", "yellow", "Eventos de canal fallidos en una cola revisable.", "En borrador con pruebas automáticas. No aplicada.", "Aplicar con el centro de canales.", DEV, "«Conexiones por establecimiento».", [HUB, "src/lib/suite/api/channel-events.server.ts"]),
  it("retries", 3, "Reintentos", "yellow", "Reintentos automáticos con esperas crecientes.", "En borrador. No aplicado.", "Aplicar con el centro de canales.", DEV, "«Cola de errores».", ["src/lib/suite/api/channel-events.server.ts"]),
  it("conn-panel", 3, "Panel de gestión de conexiones", "yellow", "Ver y gestionar conexiones, estados y errores en un solo sitio.", "El panel de la API propia funciona. El de canales no tiene pantalla.", "Construir la pantalla del centro de canales.", DEV, "«Conexiones por establecimiento».", ["src/components/suite/ApiManager.tsx", "src/routes/integraciones.tsx"]),
  // Bloque 4
  it("prices", 4, "Definición de precios", "red", "Precio mensual y anual de cada plan.", "Sin precios en el catálogo.", "Decidir los precios.", BIZ, "Decisión de negocio.", ["src/lib/suite/plan-catalog.ts"]),
  it("stripe-test", 4, "Stripe en modo prueba", "red", "Cobros de prueba activados.", "No activado por decisión tuya.", "Activar cuando lo autorices.", BIZ, "Autorización y precios.", []),
  it("sub-flow", 4, "Validación del flujo de suscripción", "red", "Contratar, renovar y cancelar con cobro de prueba.", "No existe todavía.", "Probar tras activar Stripe en prueba.", VAL, "«Stripe en modo prueba».", []),
  it("domain", 4, "Configuración de dominio", "red", "Dominio propio para la aplicación y el correo.", "Sin dominio propio configurado.", "Elegir y conectar el dominio.", BIZ, "Compra o acceso al dominio.", [], true),
  it("email-tx", 4, "Correo transaccional", "red", "Correos de la aplicación desde el dominio propio.", "Sin dominio de correo configurado.", "Configurar el dominio de correo.", DEV, "«Configuración de dominio».", [], true),
  it("invites", 4, "Invitaciones de personal", "yellow", "Enlaces de un solo uso con caducidad.", "El enlace funciona y está probado; el correo no sale sin dominio.", "Enviar la invitación por correo cuando haya dominio.", DEV, "«Correo transaccional».", ["src/routes/invitacion.tsx"]),
  it("pw-recovery", 4, "Recuperación de contraseñas", "yellow", "Enlace de recuperación y nueva contraseña.", "Pantallas hechas. Sin prueba con un correo real.", "Probar con un enlace real en una pestaña nueva.", VAL, "«Correo transaccional».", ["src/routes/reset-password.tsx", "src/lib/suite/recovery.ts"]),
  it("publish-prep", 4, "Preparación de publicación", "yellow", "Aplicación publicada y revisada.", "Publicada en la dirección provisional. Falta dominio y revisión final.", "Revisión final en ordenador y móvil antes de anunciar.", VAL, "«Configuración de dominio».", []),
  // Bloque 5
  it("ota-booking", 5, "Conexión oficial con Booking.com", "red", "Canal directo certificado.", "Booking.com tiene pausada la admisión de nuevos proveedores.", "Solicitar acceso cuando reabra.", EXT, "Acceso de socio de Booking.com.", ["src/lib/suite/api/connectors.server.ts"], true),
  it("ota-expedia", 5, "Conexión oficial con Expedia", "red", "Canal directo certificado.", "Requiere alta como socio de conectividad y certificación.", "Iniciar la solicitud de socio.", EXT, "Alta y certificación de Expedia.", ["src/lib/suite/api/connectors.server.ts"], true),
  it("ota-airbnb", 5, "Conexión oficial con Airbnb", "red", "Canal directo certificado.", "Airbnb no acepta solicitudes; solo invita.", "Esperar invitación.", EXT, "Invitación de Airbnb.", ["src/lib/suite/api/connectors.server.ts"], true),
  it("booking-engine", 5, "Booking Engine propio", "red", "Reservas directas desde la web del hotel.", "No construido.", "Planificar tras el lanzamiento.", DEV, "Tarifas por temporada.", []),
  it("master-vision", 5, "Visión Maestra multiempresa avanzada", "red", "Panel consolidado de varios hoteles y empresas.", "No construida.", "Planificar tras el lanzamiento.", DEV, "Ninguna.", []),
  it("seasons", 5, "Tarifas por temporada", "red", "Precios por tipología y temporada.", "Hoy cada habitación tiene una tarifa fija.", "Planificar tras el lanzamiento.", DEV, "Ninguna.", []),
  it("revenue-mgmt", 5, "Revenue Management", "yellow", "Ingresos, presupuesto y recomendaciones.", "Ingresos reales y presupuesto funcionan. Sin recomendaciones.", "Ampliar tras las tarifas por temporada.", DEV, "«Tarifas por temporada».", ["src/lib/suite/revenue.ts"]),
];

export interface ItemState {
  item: LaunchItem; status: LaunchStatus; blocked: boolean; next: string; updatedAt: string;
  passed: number; failed: number; history: LaunchEvent[];
}
/** Estado actual de una funcionalidad: el estado base más su historial en orden. Un bloqueo se muestra en rojo y una prueba fallida retira el verde. */
export function itemState(item: LaunchItem, events: LaunchEvent[]): ItemState {
  const history = events.filter((e) => e.itemKey === item.key).sort((a, b) => a.id - b.id);
  let status = item.base, blocked = false, next = item.next, passed = 0, failed = 0;
  for (const e of history) {
    if (e.kind === "status" && e.status) status = e.status;
    if (e.kind === "test") { if (e.passed) passed++; else { failed++; if (status === "green") status = "yellow"; } }
    if (e.kind === "block") blocked = true;
    if (e.kind === "unblock") blocked = false;
    if (e.nextAction) next = e.nextAction;
  }
  const last = history[history.length - 1];
  return { item, status: blocked ? "red" : status, blocked, next, updatedAt: last?.at ?? BASELINE_DATE, passed, failed, history };
}
/** Verde exige al menos una prueba aprobada registrada; la base lo comprueba también. */
export const canMarkGreen = (st: ItemState) => st.passed > 0;

export function blockSummary(n: number, events: LaunchEvent[]) {
  const states = LAUNCH_ITEMS.filter((i) => i.block === n).map((i) => itemState(i, events));
  const done = states.filter((s) => s.status === "green").length;
  const blocked = states.filter((s) => s.status === "red").length;
  const status: LaunchStatus = done === states.length ? "green" : done === 0 && blocked === states.length ? "red" : "yellow";
  const pending = states.find((s) => s.status !== "green");
  return {
    n, states, done, pending: states.length - done, blocked, status,
    percent: states.length ? Math.round((done / states.length) * 100) : 0,
    next: pending ? `${pending.item.name}: ${pending.next}` : "Bloque cerrado.",
    external: states.filter((s) => s.item.external && s.status !== "green").map((s) => s.item.deps),
    updatedAt: states.reduce((m, s) => (s.updatedAt > m ? s.updatedAt : m), BASELINE_DATE),
  };
}
/** Avance del lanzamiento: solo cuentan los bloques que lo condicionan (1 a 4). */
export function launchSummary(events: LaunchEvent[]) {
  const blocks = LAUNCH_BLOCKS.map((b) => ({ ...b, ...blockSummary(b.n, events) }));
  const core = blocks.filter((b) => b.launch);
  const total = core.reduce((s, b) => s + b.states.length, 0), done = core.reduce((s, b) => s + b.done, 0);
  const tests = events.filter((e) => e.kind === "test");
  return {
    blocks, total, done, pending: total - done,
    blocked: core.reduce((s, b) => s + b.blocked, 0),
    percent: total ? Math.round((done / total) * 100) : 0,
    testsPassed: tests.filter((e) => e.passed).length, testsFailed: tests.filter((e) => !e.passed).length,
    closedBlocks: core.filter((b) => b.status === "green").length, coreBlocks: core.length,
    updatedAt: blocks.reduce((m, b) => (b.updatedAt > m ? b.updatedAt : m), BASELINE_DATE),
  };
}
