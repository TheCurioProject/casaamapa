'use server';

import {
  BookingValidationError,
  CHECKOUT_HOLD_MINUTES,
  parseDateOnly,
  validateGuest,
  validateStay,
} from '@/lib/booking';
import { getStripe } from '@/lib/stripe';
import { webAttachIntent, webExpire, webHold } from '@/lib/web-booking';

type CheckoutInput = {
  apartmentId: string;
  checkIn: string;
  checkOut: string;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  guests: number;
};

/**
 * Website reservations are always paid in full with Stripe. CALA holds the
 * dates (a pending reservation) and confirms it when the payment arrives.
 */
export async function createCheckout(input: CheckoutInput) {
  try {
    const guest = validateGuest(input);
    validateStay(parseDateOnly(input.checkIn), parseDateOnly(input.checkOut));

    const hold = await webHold({
      listing: input.apartmentId,
      arrival: input.checkIn,
      departure: input.checkOut,
      people: input.guests,
      guest: { name: guest.guestName, email: guest.guestEmail, phone: guest.guestPhone },
      holdMinutes: CHECKOUT_HOLD_MINUTES,
    });

    try {
      const paymentIntent = await getStripe().paymentIntents.create(
        {
          amount: hold.amountMinor,
          currency: 'mxn',
          automatic_payment_methods: { enabled: true },
          receipt_email: guest.guestEmail,
          description: `Reserva Casa Amapa - ${hold.unitName}`,
          metadata: {
            bookingId: hold.reservationId,
            confirmationCode: hold.confirmationCode,
            apartmentId: input.apartmentId,
            checkIn: input.checkIn,
            checkOut: input.checkOut,
          },
        },
        { idempotencyKey: `booking-${hold.reservationId}-payment-v1` },
      );
      if (!paymentIntent.client_secret) throw new Error('Stripe did not return a client secret');
      await webAttachIntent(hold.reservationId, paymentIntent.id);

      return {
        success: true as const,
        bookingId: hold.reservationId,
        clientSecret: paymentIntent.client_secret,
        totalPrice: hold.totalPrice,
        chargeAmount: hold.amountMinor / 100,
        depositPercentage: 100,
      };
    } catch (error) {
      // Nothing was charged: give the dates back at once.
      await webExpire(
        hold.reservationId,
        `No se pudo iniciar el pago: ${error instanceof Error ? error.message : String(error)}`,
      ).catch((releaseError) => console.error(`Could not release checkout ${hold.reservationId}:`, releaseError));
      throw error;
    }
  } catch (error) {
    if (error instanceof BookingValidationError) return { error: error.message };
    console.error('Error creating checkout:', error);
    return { error: 'No se pudo iniciar el pago. Intenta nuevamente.' };
  }
}
