# Decisiones P0.6 antes de implementar

## Traslados
Conservar una reserva y añadir eventos `transfers` inmutables: origen, destino, día operativo, instante ISO, motivo, identidad y nombre del responsable. Derivar tramos de ocupación de estos eventos, sin guardar un segundo inventario. `room` sigue siendo la habitación actual para recepción/limpieza. Los datos antiguos sin eventos conservan su representación; no reconstruir historia inexistente.

El hotel vende noches: los tramos usan [entrada, salida), y el destino recibe la noche del día del traslado. La hora se conserva en el evento, sin introducir inventario horario. Un huésped aún alojado bloquea físicamente el destino aunque su salida prevista ya haya vencido. Origen sucio + tarea + reserva se guardan en el mismo lote existente. Eventos anteriores no se editan ni eliminan.

Precio: Franco confirmó «conservar importe»: el traslado sin cambios de fechas no modifica el total contratado. No imponer recargos ni revalorizar noches consumidas. No combinar traslado y modificación de fechas en una sola operación; modificar salida por separado. Mantener el comportamiento previo para cambios antes del check-in.

## Alta
Reutilizar company_worlds → suite_sync_world y la cola existente. Confirmar escritura y lectura de hotel/habitaciones antes de navegar. La protección de límites sigue en los borradores P0.4, nunca solo en el cliente. No habilitar nuevas reglas comerciales.

## API, motor y SaaS
Ampliar la proyección existente con tramos sin datos personales. Documentar el contrato integral y los recursos aún ausentes; no presentar endpoints de diseño como implementados. No habilitar motor público, administración global nueva o contratación sin decisiones de permisos, catálogo y precios.
