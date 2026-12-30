import type { AssetId } from "@/cala/assets/registry";
import type { Permission, Role } from "@/cala/domain/model";
export const navigation: {
  path: string;
  label: string;
  icon: AssetId;
  group: string;
  permission?: Permission;
  /** Roles that never see this entry even with the permission. */
  hiddenFor?: Role[];
  featured?: boolean;
}[] = [
  { path: "inicio", label: "Inicio", icon: "home", group: "OPERACIÓN" },
  {
    path: "calendario",
    label: "Calendario",
    icon: "calendar",
    group: "OPERACIÓN",
    permission: "reservation.read",
  },
  {
    path: "reservas",
    label: "Reservas",
    icon: "reservation",
    group: "OPERACIÓN",
    permission: "reservation.read",
    // Housekeeping reads reservations only to see the calendar.
    hiddenFor: ["housekeeping"],
  },
  {
    path: "inbox",
    label: "Inbox",
    icon: "inbox",
    group: "OPERACIÓN",
    permission: "message.read",
  },
  {
    path: "huespedes",
    label: "Huéspedes",
    icon: "guests",
    group: "OPERACIÓN",
    permission: "guest.pii.read",
  },
  {
    path: "inventario",
    label: "Inventario",
    icon: "inventory",
    group: "OPERACIÓN",
  },
  {
    path: "tarifas",
    label: "Tarifas y restricciones",
    icon: "rates",
    group: "GESTIÓN",
    permission: "rates.write",
  },
  {
    path: "precios",
    label: "Precios inteligentes",
    icon: "trend-up",
    group: "GESTIÓN",
    permission: "rates.write",
  },
  {
    path: "canales",
    label: "Canales",
    icon: "channels",
    group: "GESTIÓN",
    permission: "channel.manage",
  },
  {
    path: "limpieza",
    label: "Housekeeping",
    icon: "housekeeping",
    group: "GESTIÓN",
  },
  {
    path: "mantenimiento",
    label: "Mantenimiento",
    icon: "maintenance",
    group: "GESTIÓN",
  },
  {
    path: "finanzas",
    label: "Finanzas",
    icon: "finance",
    group: "GESTIÓN",
    permission: "finance.read",
  },
  {
    path: "plantillas",
    label: "Plantillas de mensajes",
    icon: "message",
    group: "HERRAMIENTAS",
    permission: "message.read",
  },
  {
    path: "mercado",
    label: "Estudio de mercado",
    icon: "reports",
    group: "HERRAMIENTAS",
    permission: "report.read",
  },
  {
    path: "automatizaciones",
    label: "Automatizaciones",
    icon: "automation",
    group: "HERRAMIENTAS",
    permission: "automation.write",
  },
  {
    path: "actividad",
    label: "Activity Center",
    icon: "activity",
    group: "HERRAMIENTAS",
  },
  {
    path: "equipo",
    label: "Equipo y permisos",
    icon: "team",
    group: "CONFIGURACIÓN",
    permission: "team.manage",
  },
  {
    path: "cuenta",
    label: "Mi cuenta",
    icon: "key",
    group: "CONFIGURACIÓN",
  },
  {
    path: "ajustes",
    label: "Configuración",
    icon: "settings",
    group: "CONFIGURACIÓN",
  },
  {
    path: "onboarding",
    label: "Nueva propiedad",
    icon: "plus",
    group: "CONFIGURACIÓN",
    permission: "property.write",
    featured: true,
  },
];

/** Entries this member may open. */
export function visibleNavigation(
  can: (permission: Permission) => boolean,
  role: Role,
) {
  return navigation.filter(
    (n) => (!n.permission || can(n.permission)) && !n.hiddenFor?.includes(role),
  );
}
