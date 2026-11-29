import type Stripe from 'stripe';
import { webApplyIntent, webEventDone, webEventSeen } from '@/lib/web-booking';

const SUPPORTED_EVENTS = new Set([
  'payment_intent.succeeded',
  'payment_intent.processing',
  'payment_intent.payment_failed',
  'payment_intent.canceled',
]);

function latestCard(paymentIntent: Stripe.PaymentIntent) {
  const charge = typeof paymentIntent.latest_charge === 'object' ? paymentIntent.latest_charge : null;
  const card = charge ? charge.payment_method_details?.card : null;
  return { brand: card?.brand ?? null, last4: card?.last4 ?? null };
}

/**
 * Tells CALA what Stripe says about a website PaymentIntent. CALA confirms the
 * reservation, records the payment, or releases the dates; a late event never
 * undoes a recorded payment.
 */
export async function applyPaymentIntentState(paymentIntent: Stripe.PaymentIntent) {
  const card = latestCard(paymentIntent);
  return webApplyIntent({
    intent: paymentIntent.id,
    reservation: paymentIntent.metadata?.bookingId || null,
    status: paymentIntent.status,
    amountReceived: paymentIntent.amount_received,
    currency: paymentIntent.currency,
    cardBrand: card.brand,
    cardLast4: card.last4,
    failure: paymentIntent.last_payment_error?.message ?? (paymentIntent.status === 'canceled' ? 'Stripe canceló el pago' : null),
  });
}

export async function processStripeEvent(event: Stripe.Event, intentOverride?: Stripe.PaymentIntent) {
  if (!SUPPORTED_EVENTS.has(event.type)) return { handled: false as const };
  const paymentIntent = intentOverride ?? (event.data.object as Stripe.PaymentIntent);

  if (await webEventSeen(event.id, event.type, paymentIntent.id)) {
    return { handled: true as const, duplicate: true as const, bookingId: paymentIntent.metadata?.bookingId || null };
  }

  try {
    const booking = await applyPaymentIntentState(paymentIntent);
    await webEventDone(event.id, booking.reservationId, null);
    return { handled: true as const, duplicate: false as const, booking: { id: booking.reservationId, status: booking.status } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await webEventDone(event.id, null, message).catch(() => null);
    throw error;
  }
}
