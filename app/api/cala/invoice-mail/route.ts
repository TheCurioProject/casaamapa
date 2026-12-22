import { NextResponse } from "next/server";
import { Resend } from "resend";
import { z } from "zod";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { assertWritable, requireCalaAccess } from "@/lib/cala/access";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { untyped } from "@/lib/cala/connectors/calendar-sync";
import { grants } from "@/cala/domain/identity/permissions";
import type { Payment, Role } from "@/cala/domain/model";
import { methodLabel, summarizePayments } from "@/cala/domain/reservations/payments";
import { getInvoiceHtml } from "@/lib/invoice-template";
import { parseDateOnly } from "@/lib/booking";
import { limits, throttle } from "@/lib/cala/throttle";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Sends (or re-sends) a reservation's invoice to the guest, with the same
 * Casa Amapa e-mail the website sends after a card payment. Every read goes
 * through the person's own session, so row-level security decides what they see.
 */
const input = z.object({
  propertyId: z.string().uuid(),
  reservationId: z.string().uuid(),
  to: z.string().trim().email().max(254),
});

type ReservationRow = {
  id: string;
  guest_id: string;
  arrival_date: string;
  departure_date: string;
  adults: number;
  children: number;
  total_minor: number;
  confirmation_code: string;
};
type PaymentRow = {
  id: string;
  amount_minor: number;
  status: string;
  concept: string | null;
  method_type: string | null;
  provider: string;
  received_at: string;
};

type Answer = { data: unknown; error: { code?: string } | null };
/** A failed read is reported as such: ignoring it passes for "doesn't exist" or a wrong total. */
function read<T>(step: string, { data, error }: Answer): T {
  if (error) {
    console.error(JSON.stringify({ code: "INVOICE_READ_FAILED", step, kind: error.code ?? "unknown" }));
    throw new DomainError("READ_FAILED", "No pudimos leer los datos de la reserva. Inténtalo de nuevo.", 502);
  }
  return data as T;
}

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const access = await requireCalaAccess();
    assertWritable(access);
    const role = access.member.role_key as Role;
    invariant(
      grants[role]?.includes("reservation.write"),
      "FORBIDDEN",
      "Tu acceso no permite enviar invoices.",
      403,
    );
    const cmd = input.parse(await body(request));
    await throttle(limits.outside("invoice-mail", access.organizationId, 100));
    invariant(
      Boolean(process.env.RESEND_API_KEY?.trim()),
      "MAIL_NOT_READY",
      "El envío de correos no está configurado (falta RESEND_API_KEY).",
      503,
    );
    const db = untyped(access.client);

    // `total_minor` can't be selected from the table (read_hardening migration):
    // the function returns it to whoever may read finances.
    const reservation = read<ReservationRow[] | null>(
      "reservation",
      await db.rpc("pms_reservations", { org: access.organizationId, prop: cmd.propertyId }),
    )?.find((row) => row.id === cmd.reservationId);
    invariant(reservation, "NOT_FOUND", "La reserva ya no existe.", 404);

    const folio = read<{ id: string } | null>(
      "folio",
      await db.from("folios").select("id").eq("reservation_id", reservation.id).maybeSingle(),
    );
    const folioId = folio?.id ?? "00000000-0000-0000-0000-000000000000";
    const [g, u, items, paid] = await Promise.all([
      db.from("guests").select("first_name,last_name").eq("id", reservation.guest_id).maybeSingle(),
      db
        .from("reservation_units")
        .select("units(name)")
        .eq("reservation_id", reservation.id)
        .not("unit_id", "is", null)
        .limit(1)
        .maybeSingle(),
      db.from("folio_items").select("total_minor").eq("folio_id", folioId),
      db
        .from("payments")
        .select("id,amount_minor,status,concept,method_type,provider,received_at")
        .eq("reservation_id", reservation.id),
    ]);
    const guest = read<{ first_name: string; last_name: string } | null>("guest", g);
    const unitName = read<{ units?: { name?: string } } | null>("unit", u)?.units?.name ?? "Casa Amapa";

    // Same total the panel's invoice shows: the folio, else the reservation.
    const lines = read<{ total_minor: number }[] | null>("items", items) ?? [];
    const totalMinor = lines.length
      ? lines.reduce((sum, i) => sum + Number(i.total_minor), 0)
      : Number(reservation.total_minor);
    const payments = (read<PaymentRow[] | null>("payments", paid) ?? []).map(
      (p): Payment => ({
        id: p.id,
        propertyId: cmd.propertyId,
        reservationId: reservation.id,
        amountMinor: Number(p.amount_minor),
        provider: p.provider,
        externalId: "",
        status: p.status as Payment["status"],
        createdAt: p.received_at,
        concept: (p.concept ?? "payment") as Payment["concept"],
        method: p.method_type ?? undefined,
        note: "",
      }),
    );
    const paidMinor = Math.max(0, summarizePayments(payments).paidMinor);
    const lastMethod = payments.filter((p) => p.status === "succeeded").at(-1)?.method;

    const html = getInvoiceHtml({
      id: reservation.id,
      guestName: guest ? `${guest.first_name} ${guest.last_name}`.trim() : "huésped",
      checkIn: parseDateOnly(reservation.arrival_date),
      checkOut: parseDateOnly(reservation.departure_date),
      guests: reservation.adults + reservation.children,
      isManual: true,
      totalPrice: totalMinor / 100,
      depositPercentage: totalMinor > 0 ? Math.round((paidMinor / totalMinor) * 1000) / 10 : 100,
      paymentAmountCents: paidMinor,
      amountPaidCents: paidMinor,
      paymentBrand: null,
      paymentLast4: null,
      paymentMethod: methodLabel[lastMethod ?? ""] ?? "Pago registrado",
      unit: { name: unitName },
    });

    const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from: process.env.EMAIL_FROM || "Casa Amapa <reservas@casaamapa.com>",
      to: [cmd.to],
      subject: `Confirmación de reserva y comprobante - Casa Amapa (${unitName})`,
      html,
    });
    if (error)
      throw new DomainError("SEND_FAILED", `El servicio de correo rechazó el envío: ${error.message}`.slice(0, 300), 502);
    return NextResponse.json({ ok: true, to: cmd.to, id: data?.id ?? null });
  } catch (error) {
    return failure(error);
  }
}
