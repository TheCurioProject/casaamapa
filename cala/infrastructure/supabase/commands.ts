import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/cala/infrastructure/db/database.types";
import type { CommandGateway } from "@/cala/application/ports/command-gateway";
import { commandSchema } from "@/cala/application/schemas";
import { DomainError } from "@/cala/domain/shared/errors";
import { z } from "zod";
export const commandErrors: Record<string, string> = {
  PLAN_PROPERTY_LIMIT:
    "Llegaste al máximo de propiedades de tu plan. Sube de plan en Configuración → Suscripción para agregar más.",
  PLAN_UNIT_LIMIT:
    "Llegaste al máximo de unidades en una sola propiedad de tu plan. Sube de plan en Configuración → Suscripción para agregar más.",
  PLAN_TOTAL_UNIT_LIMIT:
    "Llegaste al máximo de unidades en total de tu plan. Sube de plan en Configuración → Suscripción para agregar más.",
  PLAN_FEATURE_MARKET:
    "El estudio de mercado está disponible desde el plan Pro. Cambia de plan en Configuración → Suscripción.",
  SUBSCRIPTION_INACTIVE:
    "Tu espacio está en modo solo lectura porque la suscripción no está activa. Actívala en Configuración → Suscripción.",
  ORGANIZATION_CREATE_DISABLED:
    "Los espacios nuevos se crean al registrarse en CALA.",
  CHECKOUT_BUFFER_MANAGED:
    "Esta noche de preparación se gestiona con la reserva. Cambia o cancela la estancia para actualizarla.",
  RETREAT_BLOCK_MANAGED:
    "Este bloqueo pertenece a un retiro. Cambia sus fechas o desactívalo en Casa Caballo Soñador → Retiros.",
  SITE_INVENTORY_SCOPE:
    "La web vende esta villa completa. Utiliza su unidad vinculada; las habitaciones necesitan una configuración de inventario específica.",
  VERSION_CONFLICT:
    "Otra persona actualizó este registro. Recarga y revisa el cambio antes de guardar.",
  VERSION_CONFLICT_OR_MESSAGE_STATE:
    "El mensaje cambió o ya no es un borrador editable. Recarga la conversación.",
  UNIT_CONFLICT:
    "La unidad o un espacio relacionado ya está ocupado o bloqueado en alguna noche de la estancia.",
  INVALID_INVENTORY_OR_OCCUPANCY:
    "Los huéspedes superan la capacidad de este alojamiento. Revisa adultos y menores.",
  NO_AVAILABILITY:
    "No hay disponibilidad para todas las noches de la estancia.",
  ROOM_NOT_READY:
    "La habitación de destino necesita limpieza antes del traslado.",
  IN_HOUSE_DATES:
    "Una estancia en casa solo puede cambiar de unidad conservando sus fechas.",
  STAY_DURATION:
    "El traslado conserva el número de noches. Edita la reserva para cambiar la duración.",
  NO_CHANGE: "La estancia ya está en esa unidad y esas fechas.",
  INVALID_UNIT: "Selecciona una unidad activa de esta propiedad.",
  INVALID_RATE:
    "El plan y el tipo de inventario deben pertenecer a esta propiedad.",
  RATE_RESTRICTION:
    "La estancia no cumple las restricciones de la tarifa de destino.",
  FOLIO_MISSING_OR_CLOSED:
    "El folio está cerrado o falta el cargo de alojamiento. Revísalo antes de recalcular.",
  MARKET_CURRENCY:
    "La moneda de las observaciones debe coincidir con la propiedad.",
  FUTURE_OBSERVATION: "La fecha de observación de mercado no puede ser futura.",
  DUPLICATE_OBSERVATION: "El lote contiene observaciones duplicadas.",
  UNKNOWN_VARIABLE:
    "La plantilla contiene una variable desconocida. Revisa las variables disponibles.",
  PAST_SCHEDULE: "La fecha de envío solicitada debe estar en el futuro.",
  RESERVATION_INACTIVE:
    "La reserva ya no está activa; puedes añadir una nota interna.",
  INVALID_PROVIDER: "Elige un canal compatible con el asistente de conexión.",
  INVALID_CHANNEL_SETTINGS: "Revisa el modo de sincronización del canal.",
  INVALID_MAPPING:
    "Cada vínculo necesita un alojamiento, una tarifa de esta propiedad y el ID del anuncio.",
  DUPLICATE_MEMBER: "Esta persona ya pertenece al equipo.",
  INVITE_USER_MISSING:
    "No se encontró la cuenta de esa persona. Vuelve a enviar la invitación.",
  SELF_ROLE: "No puedes cambiar ni retirar tu propio acceso.",
  OWNER_TRANSFER_REQUIRED:
    "El propietario no se modifica desde Equipo; la transferencia requiere un proceso aparte.",
  INVALID_ROLE: "Elige un rol válido.",
  TASK_NOT_YOURS:
    "Esta tarea está asignada a otra persona. Solo ella o un responsable (propietario, administrador o gerente) puede cerrarla.",
  INVALID_TRIGGER: "Elige cuándo se ejecuta la regla.",
  INVALID_STATUS: "Elige un estado válido para la tarea.",
  INVALID_TASK_KIND: "Elige si la tarea es de limpieza o de mantenimiento.",
  INVALID_ASSIGNEE: "Esa persona no tiene acceso a esta propiedad.",
  SCOPE_ESCALATION:
    "Solo puedes gestionar el acceso a las propiedades que tú tienes asignadas.",
  INVALID_SCOPE: "Elige propiedades de esta organización.",
  DUPLICATE_UNIT: "Ya existe una unidad con ese nombre en la propiedad.",
  INVALID_PARENT: "Elige una casa de esta propiedad.",
  ROOM_HAS_ROOMS:
    "Esta casa tiene habitaciones registradas. Elimínalas primero o deja la casa fuera de servicio.",
  ROOM_HAS_RESERVATIONS:
    "Tiene reservas en su historial, así que no se puede borrar. Déjala fuera de servicio para dejar de venderla.",
  ROOM_ON_WEBSITE:
    "Se publica en la página web. Déjala fuera de servicio en lugar de borrarla.",
  ROOM_HAS_CALENDAR_SYNC:
    "Tiene un calendario iCal conectado. Desconéctalo antes de borrarla.",
  ROOM_HAS_CHANNEL:
    "Está vinculada a un canal de venta. Quita el vínculo antes de borrarla.",
  INVALID_RENTAL_MODE: "Elige cómo se renta la casa.",
  RENTAL_MODE_NEEDS_ROOMS:
    "Registra al menos una habitación dentro de la casa para elegir cómo se renta.",
  INVALID_INVENTORY: "Elige un tipo de alojamiento de esta propiedad.",
  NOT_FOUND: "El registro ya no existe. Recarga la vista.",
  RESERVATION_IN_TRASH:
    "Esta reserva está en la papelera. Recupérala para editarla.",
  ALREADY_IN_TRASH: "Esta reserva ya está en la papelera.",
  NOT_IN_TRASH:
    "La reserva ya no está en la papelera: se recuperó o se borró definitivamente. Recarga la vista.",
  INVALID_BUTTONS:
    "Revisa los botones: cada uno necesita un texto y un enlace que empiece por https://, mailto: o tel:",
  INVALID_DOCUMENT: "Uno de los documentos adjuntos ya no existe. Recarga la vista.",
  TOO_MANY_DOCUMENTS: "Puedes adjuntar hasta 5 documentos por mensaje.",
  AUTO_NEEDS_TRIGGER:
    "Para enviarlo automáticamente elige cuándo: fecha de reserva, llegada o salida.",
  PAYMENT_PROVIDER_LOCKED:
    "Los pagos cobrados con Stripe no se editan ni se borran desde CALA.",
  INVALID_PAYMENT: "Revisa el concepto, el método, el estado y el importe del pago.",
  INVALID_AMOUNT: "El importe debe ser mayor que cero.",
  INVALID_PRICE: "Escribe un precio válido para la estancia.",
  DUPLICATE_MAPPING:
    "Cada alojamiento y cada ID del canal solo puede vincularse una vez.",
};
/** Only whitelisted, actionable database errors reach the person. */
export function commandFailure(error: { code: string; message: string }) {
  const known = commandErrors[error.message];
  return new DomainError(
    known ? error.message : "DATABASE_COMMAND_REJECTED",
    error.code === "42501" && !known
      ? "Tu acceso no permite esta operación. Revisa la propiedad y tus permisos."
      : (known ??
          "No se pudo guardar. Revisa el estado, los permisos y la disponibilidad."),
    error.message === "SUBSCRIPTION_INACTIVE"
      ? 402
      : error.code === "42501"
        ? 403
        : 409,
  );
}
const resultSchema = z.object({
  id: z.string(),
  message: z.string(),
  warning: z.string().optional(),
  secretUrl: z
    .string()
    .regex(/^\/api\/ical\?token=[a-f0-9]{64}$/)
    .optional(),
});
export function commandResult(data: unknown) {
  const result = resultSchema.parse(data);
  if (result.secretUrl)
    result.secretUrl = result.secretUrl.replace("/api/ical?", "/api/cala/ical/?");
  return result;
}
/** Production adapter for server routes that run a command themselves. */
export class SupabaseCommandGateway implements CommandGateway {
  constructor(private client: SupabaseClient<Database>) {}
  async execute(input: unknown, idempotencyKey: string) {
    const command = commandSchema.parse(input);
    const { data, error } = await this.client.rpc("pms_command", {
      command: command as Json,
      idempotency_key: idempotencyKey,
    });
    if (error) throw commandFailure(error);
    return commandResult(data);
  }
}
