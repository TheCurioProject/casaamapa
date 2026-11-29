import { after, NextResponse } from 'next/server';
import { getStripe } from '@/lib/stripe';
import { applyPaymentIntentState } from '@/lib/payment-processing';
import { sendBookingNotifications } from '@/lib/notifications';
import { webCheckout } from '@/lib/web-booking';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The page Stripe returns to asks here whether the payment already arrived. */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { bookingId?: string; paymentIntentId?: string };
    if (!body.bookingId || !body.paymentIntentId || !UUID.test(body.bookingId) || !/^pi_[A-Za-z0-9]+$/.test(body.paymentIntentId)) {
      return NextResponse.json({ error: 'Missing payment reference' }, { status: 400 });
    }

    const intent = await getStripe().paymentIntents.retrieve(body.paymentIntentId, { expand: ['latest_charge'] });
    if (intent.metadata?.bookingId !== body.bookingId) {
      return NextResponse.json({ error: 'Payment metadata mismatch' }, { status: 403 });
    }

    const updated = await applyPaymentIntentState(intent);
    if (updated.status === 'confirmed') {
      after(async () => {
        await sendBookingNotifications(updated.reservationId).catch((error) => {
          console.error(`Could not send notifications for booking ${updated.reservationId}:`, error);
        });
      });
    }
    const details = await webCheckout(updated.reservationId);

    return NextResponse.json({
      status: updated.status,
      paid: updated.status === 'confirmed',
      invoiceSent: Boolean(details?.confirmationSentAt),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/CHECKOUT_NOT_FOUND/.test(message)) return NextResponse.json({ status: 'not_found' }, { status: 404 });
    if (/INTENT_MISMATCH/.test(message)) return NextResponse.json({ error: 'Payment reference mismatch' }, { status: 403 });
    console.error('Payment reconciliation failed:', error);
    return NextResponse.json({ error: 'Could not verify payment' }, { status: 500 });
  }
}
