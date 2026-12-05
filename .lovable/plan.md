# Fase 2 — suscripciones y planes comerciales

## Alcance
Completar suscripciones por organización, administración global de Suite, límites en servidor, historial y una pestaña dentro de Configuración. No iniciar cobros ni modificar hoteles existentes.

## Bloques
1. Cerrar la auditoría: pruebas iniciales, catálogo 0016/0017, suscripciones 0015, permisos y puntos de escritura PMS/API.
2. Añadir contratos y funciones de servidor para consultar el catálogo, organizaciones, uso, suscripciones e historial. Solo el rol global `suite_admin`, verificado en servidor, podrá administrar; los dueños conservarán la lectura de su propia suscripción.
3. Completar el circuito atómico de asignación, cambio, suspensión, reactivación y cancelación, con motivo, fechas válidas y eventos de auditoría. Las organizaciones sin suscripción seguirán siendo legacy y sin restricciones nuevas.
4. Aplicar los límites persistidos en las escrituras de hoteles, habitaciones, usuarios, módulos, operaciones e integraciones API. Impedir cambios a un plan incompatible con el uso actual; las suscripciones no operativas quedarán en solo lectura sin borrar datos.
5. Ampliar Configuración con una pestaña administrativa responsive: planes, parámetros editables, disponibilidad comercial, organizaciones, uso, estado, cambios e historial. Precios no definidos se mostrarán como pendientes.
6. Añadir pruebas unitarias y de PostgreSQL aislado para permisos, aislamiento, transiciones, historial, límites, API y acceso legacy. Validar compilación, suite completa y pantallas en escritorio/móvil sin escrituras reales.

## Migración necesaria, pendiente de autorización separada
Una única migración aditiva para:
- Añadir la fecha de inicio a las suscripciones existentes, sin crear ni asignar suscripciones.
- Crear funciones administrativas y de entitlement reutilizando las tablas y el campo `reason` existentes.
- Incorporar comprobaciones de límites y solo lectura a los caminos de escritura ya existentes.
- No borrar columnas ni tablas, no cambiar planes de los tres hoteles, no insertar precios y no tocar Hotel Homeless.

## Verificación y entrega
Ejecutar las pruebas aisladas con una base local desechable, toda la suite y la comprobación de tipos; observar el build automático. Probar la interfaz con una sesión administrativa de prueba si puede crearse de forma aislada. Comparar antes/después los datos de hoteles y registrar cualquier validación que quede bloqueada. La Fase 2 solo se cerrará si todas las validaciones obligatorias disponibles pasan; cualquier bloqueo quedará explícito.
