import { getStripe } from '@/lib/stripe';
import { applyPaymentIntentState } from '@/lib/payment-processing';
import { sendBookingNotifications } from '@/lib/notifications';
import { webDueCheckouts, webExpire, webUnnotified } from '@/lib/web-booking';

/**
 * Safety net behind the Stripe webhook: checkouts past their hold are checked
 * with Stripe before their dates go back on sale, and confirmation e-mails that
 * failed are sent again.
 */
export async function reconcilePayments() {
  const stripe = getStripe();
  const stats = { checked: 0, confirmed: 0, processing: 0, expired: 0, errors: 0, notificationsRetried: 0 };

  for (const checkout of await webDueCheckouts(50)) {
    stats.checked += 1;
    try {
      if (!checkout.payment_intent_id) {
        await webExpire(checkout.reservation_id, 'El checkout venció antes de crear el pago en Stripe');
        stats.expired += 1;
        continue;
      }

      const intent = await stripe.paymentIntents.retrieve(checkout.payment_intent_id, { expand: ['latest_charge'] });
      if (intent.status === 'succeeded' || intent.status === 'processing') {
        const updated = await applyPaymentIntentState(intent);
        if (updated.status === 'confirmed') {
          stats.confirmed += 1;
          await sendBookingNotifications(updated.reservationId).catch((error) => {
            console.error(`Notification retry failed for booking ${updated.reservationId}:`, error);
          });
        } else stats.processing += 1;
        continue;
      }

      if (intent.status !== 'canceled') {
        // If Stripe refuses to cancel (a payment just succeeded), keep the hold
        // and look again next time. Dates are never freed on a failed cancel.
        await stripe.paymentIntents.cancel(intent.id);
      }
      await webExpire(checkout.reservation_id, `El checkout venció con Stripe en estado ${intent.status}`);
      stats.expired += 1;
    } catch (error) {
      stats.errors += 1;
      console.error(`Payment reconciliation failed for booking ${checkout.reservation_id}:`, error);
    }
  }

  for (const reservation of await webUnnotified(50)) {
    try {
      await sendBookingNotifications(reservation);
      stats.notificationsRetried += 1;
    } catch (error) {
      stats.errors += 1;
      console.error(`Notification reconciliation failed for booking ${reservation}:`, error);
    }
  }

  return stats;
}
