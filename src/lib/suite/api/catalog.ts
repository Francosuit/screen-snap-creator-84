export interface ProviderCatalogEntry {
  id: string;
  name: string;
  category: string;
  description: string;
  direction: "inbound" | "outbound" | "bidirectional";
  capabilities: string[];
  access: string;
  status: "available_to_integrate" | "access_required" | "not_connected";
}
/** Sales channels live in the Channel Manager (distribution.ts), not here. Extensible catalogue only. A catalogue entry is never evidence of a connection. */
export const providerCatalog: ProviderCatalogEntry[] = [
  {
    id: "booking-engine",
    name: "Motor de reservas Suite OS",
    category: "Distribución propia",
    description: "Reservas directas desde la web del hotel, guardadas en el PMS.",
    direction: "inbound",
    capabilities: ["Reservas", "Disponibilidad", "Huéspedes"],
    access: "Propio de Suite OS. Pendiente de construcción.",
    status: "not_connected",
  },
  {
    id: "payments",
    name: "Proveedores de pagos",
    category: "Pagos",
    description: "Cobros y estados de pago soportados por cada proveedor.",
    direction: "bidirectional",
    capabilities: ["Pagos"],
    access: "No hay proveedor de pagos conectado.",
    status: "not_connected",
  },
  {
    id: "guest-services",
    name: "Gestión de huéspedes",
    category: "Servicios hoteleros",
    description: "Servicios externos de experiencia y gestión del huésped.",
    direction: "bidirectional",
    capabilities: ["Huéspedes", "Eventos"],
    access: "Requiere API oficial del servicio.",
    status: "available_to_integrate",
  },
  {
    id: "custom-api",
    name: "Integraciones personalizadas",
    category: "API propia",
    description: "Aplicaciones que envían o consultan datos autorizados del PMS.",
    direction: "bidirectional",
    capabilities: ["API Key", "Reservas", "Disponibilidad", "Registros"],
    access: "Disponible mediante API DE SUITE HOTEL OS.",
    status: "available_to_integrate",
  },
];
