import { Resend } from 'resend';
import { getInvoiceHtml } from '@/lib/invoice-template';
import { parseDateOnly } from '@/lib/booking';
import { AdminNotificationEmail } from '@/components/emails/admin-notification';
import { webCheckout, webMarkNotified } from '@/lib/web-booking';

function getResend() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
  return new Resend(apiKey);
}

function sender() {
  return process.env.EMAIL_FROM || 'Casa Amapa <reservas@casaamapa.com>';
}

/**
 * The guest's receipt and the host's alert for a paid website checkout. CALA
 * also announces it in the panel (bell and push); this keeps the e-mails the
 * website always sent.
 */
export async function sendBookingNotifications(bookingId: string) {
  const booking = await webCheckout(bookingId);
  if (!booking || booking.status !== 'confirmed') return { skipped: true };

  const resend = getResend();
  const errors: string[] = [];
  let guestSent = Boolean(booking.confirmationSentAt);
  let adminSent = Boolean(booking.adminNotifiedAt);
  const checkIn = parseDateOnly(booking.checkIn);
  const checkOut = parseDateOnly(booking.checkOut);
  const total = booking.totalMinor / 100;

  if (!guestSent && booking.guestEmail) {
    const response = await resend.emails.send(
      {
        from: sender(),
        to: [booking.guestEmail],
        subject: `Confirmación de reserva y comprobante - Casa Amapa (${booking.unitName})`,
        html: getInvoiceHtml({
          id: booking.reservationId,
          guestName: booking.guestName,
          checkIn,
          checkOut,
          guests: booking.guests,
          isManual: false,
          totalPrice: total,
          depositPercentage: 100,
          paymentAmountCents: booking.amountMinor,
          amountPaidCents: booking.amountReceivedMinor,
          paymentBrand: booking.cardBrand,
          paymentLast4: booking.cardLast4,
          unit: { name: booking.unitName },
        }),
      },
      { idempotencyKey: `booking-${booking.reservationId}-guest-confirmation-v1` },
    );
    if (response.error) errors.push(`Guest email: ${response.error.message}`);
    else guestSent = true;
  }

  const adminEmail = booking.adminEmail || process.env.ADMIN_EMAIL;
  // Nothing to send is not a failure to retry every few minutes.
  if (!booking.guestEmail) guestSent = true;
  if (!adminEmail) adminSent = true;
  if (adminEmail && !adminSent) {
    const response = await resend.emails.send(
      {
        from: sender(),
        to: [adminEmail],
        subject: `Nueva reserva confirmada: ${booking.unitName} - Casa Amapa`,
        react: AdminNotificationEmail({
          guestName: booking.guestName,
          guestEmail: booking.guestEmail ?? '',
          guestPhone: booking.guestPhone ?? '',
          apartmentName: booking.unitName,
          checkIn,
          checkOut,
          amount: booking.amountReceivedMinor / 100,
          guests: booking.guests,
        }),
      },
      { idempotencyKey: `booking-${booking.reservationId}-admin-notification-v1` },
    );
    if (response.error) errors.push(`Admin email: ${response.error.message}`);
    else adminSent = true;
  }

  await webMarkNotified(booking.reservationId, guestSent, adminSent, errors.length ? errors.join('; ') : null);
  if (errors.length) throw new Error(errors.join('; '));
  return { success: true };
}
