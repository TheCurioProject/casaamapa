import { propertyDateKey } from '@/lib/calendar-dates';

/** Minutes a website checkout holds its dates while the guest pays. */
export const CHECKOUT_HOLD_MINUTES = 30;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export class BookingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BookingValidationError';
  }
}

export function parseDateOnly(value: string): Date {
  const match = DATE_ONLY.exec(value);
  if (!match) throw new BookingValidationError('La fecha no tiene un formato válido.');

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new BookingValidationError('La fecha seleccionada no existe.');
  }

  return date;
}

export function toDateOnly(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function nightsBetween(checkIn: Date, checkOut: Date): number {
  return Math.round((checkOut.getTime() - checkIn.getTime()) / DAY_MS);
}

export function propertyToday(now = new Date()) {
  return parseDateOnly(propertyDateKey(now));
}

export function validateDateRange(checkIn: Date, checkOut: Date) {
  if (!Number.isFinite(checkIn.getTime()) || !Number.isFinite(checkOut.getTime())) {
    throw new BookingValidationError('Selecciona fechas válidas.');
  }
  if (checkOut <= checkIn) {
    throw new BookingValidationError('La salida debe ser posterior a la llegada.');
  }
}

/** Checked again by CALA; this only answers early without a database round trip. */
export function validateStay(checkIn: Date, checkOut: Date) {
  validateDateRange(checkIn, checkOut);
  const nights = nightsBetween(checkIn, checkOut);
  if (nights < 1) throw new BookingValidationError('La estancia debe ser de al menos una noche.');
  if (nights > 90) throw new BookingValidationError('La estancia no puede superar 90 noches.');
  if (checkIn < propertyToday()) throw new BookingValidationError('La fecha de llegada ya pasó.');
}

export type GuestInput = {
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  guests: number;
};

export function validateGuest(input: GuestInput) {
  const guestName = input.guestName.trim().replace(/\s+/g, ' ');
  const guestEmail = input.guestEmail.trim().toLowerCase();
  const guestPhone = input.guestPhone.trim();
  if (guestName.length < 2 || guestName.length > 120) {
    throw new BookingValidationError('Escribe el nombre completo del huésped.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail) || guestEmail.length > 254) {
    throw new BookingValidationError('Escribe un correo electrónico válido.');
  }
  if (guestPhone.length < 7 || guestPhone.length > 40) {
    throw new BookingValidationError('Escribe un teléfono válido.');
  }
  if (!Number.isInteger(input.guests) || input.guests < 1 || input.guests > 12) {
    throw new BookingValidationError('La cantidad de huéspedes no es válida.');
  }
  return { guestName, guestEmail, guestPhone };
}

/** Stripe events can arrive in any order: a settled checkout keeps its payment. */
export function shouldPreserveSettledBooking(bookingStatus: string, paymentIntentStatus: string) {
  return (
    (bookingStatus === 'confirmed' || bookingStatus === 'attention_required') &&
    paymentIntentStatus !== 'succeeded'
  );
}
