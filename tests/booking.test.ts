import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  BookingValidationError,
  nightsBetween,
  parseDateOnly,
  shouldPreserveSettledBooking,
  toDateOnly,
  validateGuest,
} from '../lib/booking';
import { calendarDateKey, propertyCalendarDate, propertyDateKey } from '../lib/calendar-dates';
import { getInvoiceHtml } from '../lib/invoice-template';
import { guestError } from '../lib/web-booking';

test('date-only booking math preserves a one-night stay', () => {
  const checkIn = parseDateOnly('2030-01-10');
  const checkOut = addDays(checkIn, 1);
  assert.equal(toDateOnly(checkOut), '2030-01-11');
  assert.equal(nightsBetween(checkIn, checkOut), 1);
});

test('invalid calendar dates are rejected', () => {
  assert.throws(() => parseDateOnly('2030-02-30'), BookingValidationError);
  assert.throws(() => parseDateOnly('10/01/2030'), BookingValidationError);
});

test('guest details are cleaned and checked before CALA is asked', () => {
  assert.deepEqual(
    validateGuest({ guestName: '  Lucía   Pérez ', guestEmail: ' Lucia@Example.MX ', guestPhone: '+52 3221234567', guests: 2 }),
    { guestName: 'Lucía Pérez', guestEmail: 'lucia@example.mx', guestPhone: '+52 3221234567' },
  );
  assert.throws(() => validateGuest({ guestName: 'L', guestEmail: 'a@b.mx', guestPhone: '+52 3221234567', guests: 2 }), /nombre/);
  assert.throws(() => validateGuest({ guestName: 'Lucía', guestEmail: 'nope', guestPhone: '+52 3221234567', guests: 2 }), /correo/);
  assert.throws(() => validateGuest({ guestName: 'Lucía', guestEmail: 'a@b.mx', guestPhone: '+52 3221234567', guests: 0 }), /huéspedes/);
});

test('what CALA refuses reaches the guest in plain words; other failures stay errors', () => {
  assert.throws(() => guestError(new Error('amapa_web_hold: UNIT_CONFLICT')), (error: unknown) =>
    error instanceof BookingValidationError && /ya no están disponibles/.test(error.message));
  assert.throws(() => guestError(new Error('amapa_web_hold: RATE_RESTRICTION')), BookingValidationError);
  assert.throws(() => guestError(new Error('amapa_web_hold: 503')), (error: unknown) => !(error instanceof BookingValidationError));
});

test('late Stripe events cannot downgrade a settled booking', () => {
  assert.equal(shouldPreserveSettledBooking('confirmed', 'processing'), true);
  assert.equal(shouldPreserveSettledBooking('confirmed', 'requires_payment_method'), true);
  assert.equal(shouldPreserveSettledBooking('attention_required', 'canceled'), true);
  assert.equal(shouldPreserveSettledBooking('pending', 'processing'), false);
  assert.equal(shouldPreserveSettledBooking('confirmed', 'succeeded'), false);
});

test('property today and timestamp labels are stable across midnight in visitor timezones', () => {
  const instant = new Date('2026-11-03T05:30:00.000Z');
  assert.equal(propertyDateKey(instant), '2026-11-02');
  const originalTimezone = process.env.TZ;
  try {
    for (const zone of ['UTC', 'Pacific/Auckland', 'America/Los_Angeles']) {
      process.env.TZ = zone;
      assert.equal(propertyDateKey(instant), '2026-11-02');
      assert.equal(calendarDateKey(propertyCalendarDate(instant)), '2026-11-02');
    }
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});

test('invoice escapes guest input and displays a manual deposit balance', () => {
  const html = getInvoiceHtml({
    id: 'booking-id',
    guestName: '<script>alert(1)</script>',
    checkIn: parseDateOnly('2030-01-10'),
    checkOut: parseDateOnly('2030-01-12'),
    guests: 2,
    isManual: true,
    totalPrice: 4000,
    depositPercentage: 50,
    paymentAmountCents: 200000,
    amountPaidCents: 200000,
    paymentBrand: 'visa',
    paymentLast4: '4242',
    unit: { name: 'Tierra' },
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert/);
  assert.match(html, /Resto a Pagar/);
  assert.match(html, /2,000/);
});

test('invoice for a manual reservation shows the payment method and hides an empty deposit', () => {
  const paid = getInvoiceHtml({
    id: 'r', guestName: 'Ana', checkIn: parseDateOnly('2030-01-10'), checkOut: parseDateOnly('2030-01-12'),
    guests: 2, isManual: true, totalPrice: 3000, depositPercentage: 100, paymentAmountCents: 300000,
    amountPaidCents: 300000, paymentBrand: null, paymentLast4: null, paymentMethod: 'Transferencia', unit: { name: 'Tierra' },
  });
  assert.match(paid, /Transferencia/);
  assert.doesNotMatch(paid, /TARJETA/);
  const unpaid = getInvoiceHtml({
    id: 'r', guestName: 'Ana', checkIn: parseDateOnly('2030-01-10'), checkOut: parseDateOnly('2030-01-12'),
    guests: 2, isManual: true, totalPrice: 3000, depositPercentage: 0, paymentAmountCents: 0,
    amountPaidCents: 0, paymentBrand: null, paymentLast4: null, paymentMethod: null, unit: { name: 'Tierra' },
  });
  assert.doesNotMatch(unpaid, /Anticipo Pagado/);
  assert.match(unpaid, /Resto a Pagar/);
});
