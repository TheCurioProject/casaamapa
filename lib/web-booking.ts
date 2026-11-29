import { serviceRpc } from '@/lib/cala/service-rpc';
import { BookingValidationError } from '@/lib/booking';

/**
 * The public website books straight into CALA through the functions of
 * supabase/migrations/20270101000000_amapa_install.sql (service role only).
 * CALA is the source of truth for spaces, prices, availability and stays.
 */

export type CatalogUnit = {
  id: string;
  name: string;
  price: number;
  addStripeCommission: boolean;
  isWholeHouse: boolean;
  maxGuests: number;
  dailyPrices: { date: string; price: number }[];
};
export type StayRange = { checkIn: string; checkOut: string };
export type Hold = {
  reservationId: string;
  confirmationCode: string;
  amountMinor: number;
  totalPrice: number;
  currency: string;
  unitName: string;
};
export type CheckoutStatus = 'pending' | 'processing' | 'confirmed' | 'attention_required' | 'payment_failed' | 'expired';
export type CheckoutDetails = {
  reservationId: string;
  status: CheckoutStatus;
  confirmationCode: string;
  unitName: string;
  checkIn: string;
  checkOut: string;
  guests: number;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  totalMinor: number;
  amountMinor: number;
  amountReceivedMinor: number;
  cardBrand: string | null;
  cardLast4: string | null;
  confirmationSentAt: string | null;
  adminNotifiedAt: string | null;
  adminEmail: string | null;
};

/** What a guest reads when CALA refuses a stay. */
const GUEST_MESSAGES: [RegExp, string][] = [
  [/UNIT_CONFLICT|NO_AVAILABILITY/, 'Las fechas seleccionadas ya no están disponibles.'],
  [/RATE_RESTRICTION|DEPARTURE_CLOSED/, 'Esas fechas no se pueden reservar en línea (estancia mínima o fechas cerradas). Escríbenos y te ayudamos.'],
  [/ARRIVAL_PAST/, 'La fecha de llegada ya pasó.'],
  [/STAY_TOO_LONG/, 'La estancia no puede superar 90 noches.'],
  [/INVALID_DATES/, 'La salida debe ser posterior a la llegada.'],
  [/INVALID_OCCUPANCY/, 'La cantidad de huéspedes no es válida para este espacio.'],
  [/LISTING_NOT_FOUND/, 'El alojamiento seleccionado no existe.'],
  [/INVALID_GUEST_NAME/, 'Escribe el nombre completo del huésped.'],
  [/INVALID_GUEST_EMAIL/, 'Escribe un correo electrónico válido.'],
  [/INVALID_GUEST_PHONE/, 'Escribe un teléfono válido.'],
];

/** A refusal the guest can act on becomes a BookingValidationError; anything else is rethrown. */
export function guestError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  const known = GUEST_MESSAGES.find(([pattern]) => pattern.test(message));
  if (known) throw new BookingValidationError(known[1]);
  throw error;
}

export const webCatalog = () => serviceRpc<CatalogUnit[]>('amapa_web_catalog');

export const webUnavailable = (listing: string) =>
  serviceRpc<StayRange[]>('amapa_web_unavailable', { listing }).catch(guestError);

export const webHold = (input: {
  listing: string;
  arrival: string;
  departure: string;
  people: number;
  guest: { name: string; email: string; phone: string };
  holdMinutes: number;
}) =>
  serviceRpc<Hold>('amapa_web_hold', {
    listing: input.listing,
    arrival: input.arrival,
    departure: input.departure,
    people: input.people,
    guest: input.guest,
    hold_minutes: input.holdMinutes,
  }).catch(guestError);

export const webAttachIntent = (reservation: string, intent: string) =>
  serviceRpc<null>('amapa_web_attach_intent', { reservation, intent });

export const webApplyIntent = (input: {
  intent: string;
  reservation: string | null;
  status: string;
  amountReceived: number;
  currency: string;
  cardBrand?: string | null;
  cardLast4?: string | null;
  failure?: string | null;
}) =>
  serviceRpc<{ reservationId: string; status: CheckoutStatus }>('amapa_web_apply_intent', {
    intent: input.intent,
    reservation: input.reservation,
    intent_status: input.status,
    amount_received: input.amountReceived,
    currency_code: input.currency,
    card_brand: input.cardBrand ?? null,
    card_last4: input.cardLast4 ?? null,
    failure: input.failure ?? null,
  });

export const webExpire = (reservation: string, reason: string) =>
  serviceRpc<null>('amapa_web_expire', { reservation, reason });

export const webDueCheckouts = (max = 50) =>
  serviceRpc<{ reservation_id: string; payment_intent_id: string | null; status: CheckoutStatus }[]>('amapa_web_due_checkouts', { max_items: max });

export const webCheckout = (reservation: string) =>
  serviceRpc<CheckoutDetails | null>('amapa_web_checkout', { reservation });

export const webUnnotified = (max = 50) =>
  serviceRpc<string[]>('amapa_web_unnotified', { max_items: max });

export const webMarkNotified = (reservation: string, guestSent: boolean, adminSent: boolean, error: string | null) =>
  serviceRpc<null>('amapa_web_mark_notified', { reservation, guest_sent: guestSent, admin_sent: adminSent, error_text: error });

/** true when this Stripe event was already processed completely. */
export const webEventSeen = (id: string, type: string, intent: string | null) =>
  serviceRpc<boolean>('amapa_web_event_seen', { event_id: id, event_type: type, intent });

export const webEventDone = (id: string, reservation: string | null, error: string | null) =>
  serviceRpc<null>('amapa_web_event_done', { event_id: id, reservation, error_text: error });

export type CalendarFeed = {
  name: string;
  events: { uid: string; arrival: string; departure: string; sequence: number; cancelled: boolean; exportable: boolean }[];
};
export const webCalendar = (listing: string) => serviceRpc<CalendarFeed>('amapa_web_calendar', { listing });
