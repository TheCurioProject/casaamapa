import { NextResponse } from "next/server";
import { z } from "zod";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { assertWritable, requireCalaAccess } from "@/lib/cala/access";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { publicCalendar } from "@/cala/infrastructure/public-calendar";
import {
  fetchCalendar,
  normalizeCalendarUrl,
  parseOtaCalendar,
  providerForUrl,
} from "@/lib/cala/connectors/ical-feed";
import { syncCalendarLink, untyped } from "@/lib/cala/connectors/calendar-sync";
import { configureMail, INBOX_NOT_READY, inboxAddress, mailSetup, reception, sendSelfTest } from "@/lib/cala/connectors/mail";
import { siteUrl } from "@/lib/cala/config";
import { limits, throttle } from "@/lib/cala/throttle";
import { deliverReplies, otaRecipient, proveSender, sealSecret, smtpPreset, storedSender } from "@/lib/cala/connectors/smtp";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const provider = z.enum(["airbnb", "booking", "expedia", "vrbo", "other"]);
const id = z.string().uuid();
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("state"), propertyId: id }),
  z.object({ action: z.literal("calendar.inspect"), propertyId: id, url: z.string().min(1).max(2000) }),
  z.object({ action: z.literal("calendar.connect"), propertyId: id, unitId: id, provider, url: z.string().min(1).max(2000) }),
  z.object({ action: z.literal("calendar.sync"), propertyId: id, linkId: id }),
  z.object({ action: z.literal("calendar.closed"), propertyId: id, linkId: id, enabled: z.boolean() }),
  z.object({ action: z.literal("calendar.unlink"), propertyId: id, linkId: id }),
  z.object({ action: z.literal("calendar.export"), propertyId: id, unitId: id, provider, rotate: z.boolean().optional() }),
  z.object({ action: z.literal("inbox.enable"), propertyId: id }),
  z.object({ action: z.literal("inbox.list"), propertyId: id }),
  z.object({ action: z.literal("inbox.selftest"), propertyId: id }),
  z.object({ action: z.literal("mail.reception"), propertyId: id }),
  z.object({ action: z.literal("mail.connect"), propertyId: id, domain: z.string().trim().min(3).max(253) }),
  z.object({
    action: z.literal("sender.connect"),
    propertyId: id,
    email: z.string().trim().toLowerCase().email().max(320),
    password: z.string().min(4).max(200),
    host: z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/).regex(/^(?!.*\.(local|localhost|internal|lan|home|corp|intranet)$)/).max(253).optional(),
    port: z.union([z.literal(465), z.literal(587), z.literal(2525)]).optional(),
  }),
  z.object({ action: z.literal("sender.remove"), propertyId: id }),
  z.object({ action: z.literal("thread.reply"), propertyId: id, threadId: id, body: z.string().min(1).max(20000), manual: z.boolean().optional() }),
  z.object({ action: z.literal("thread.note"), propertyId: id, threadId: id, body: z.string().min(1).max(20000) }),
  z.object({ action: z.literal("thread.cancel"), propertyId: id, messageId: id }),
  z.object({
    action: z.literal("thread.update"),
    propertyId: id,
    threadId: id,
    version: z.number().int(),
    status: z.enum(["open", "archived"]).optional(),
    assigneeId: id.nullable().optional(),
    reservationId: id.nullable().optional(),
  }),
]);

const sqlErrors: Record<string, [string, number]> = {
  SUBSCRIPTION_INACTIVE: [
    "Tu espacio está en modo solo lectura porque la suscripción no está activa. Actívala en Configuración → Suscripción.",
    402,
  ],
  FORBIDDEN: ["Tu acceso no permite gestionar canales o mensajes en esta propiedad.", 403],
  INVALID_UNIT: ["Elige una habitación o casa activa de esta propiedad.", 422],
  INVALID_PROVIDER: ["Elige un canal compatible.", 422],
  INVALID_CALENDAR_URL: ["El enlace del calendario debe empezar por https://", 422],
  NOT_FOUND: ["El registro ya no existe. Recarga la vista.", 404],
  NO_REPLY_ADDRESS: [
    "Aún no tenemos la dirección de respuesta de esta conversación: llegará con el próximo mensaje del huésped.",
    409,
  ],
  VERSION_CONFLICT: ["Otra persona cambió esta conversación. Recarga y vuelve a intentarlo.", 409],
  VERSION_CONFLICT_OR_MESSAGE_STATE: ["Ese mensaje ya salió o se canceló.", 409],
  INVALID_MESSAGE: ["Escribe un mensaje.", 422],
};

/**
 * Where Resend announces each received e-mail. No trailing slash: this site
 * does not use trailingSlash, and Resend does not follow the 308 redirect.
 */
const inboundUrl = (request: Request) => `${siteUrl(request)}/api/cala/inbound-email`;
/** Receiving mail is set once for the whole installation: owners and admins only. */
const mailAdmin = (roleKey: string) =>
  invariant(
    roleKey === "owner" || roleKey === "admin",
    "FORBIDDEN",
    "Solo el propietario o un administrador puede activar la recepción de mensajes.",
    403,
  );

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const access = await requireCalaAccess();
    const { client, organizationId } = access;
    const cmd = input.parse(await body(request));
    const db = untyped(client);
    const origin = request.headers.get("origin")!;
    // What makes CALA's server reach other servers.
    if (cmd.action === "calendar.inspect" || cmd.action === "calendar.connect" || cmd.action === "calendar.sync")
      await throttle(limits.outside("calendar", organizationId, 240));
    if (cmd.action === "sender.connect") await throttle(limits.outside("smtp", organizationId, 20));
    if (cmd.action === "inbox.selftest") await throttle(limits.outside("selftest", organizationId, 10));
    if (cmd.action === "mail.connect") await throttle(limits.outside("mail-connect", organizationId, 20));
    if (cmd.action === "thread.reply") await throttle(limits.outside("reply", organizationId, 200));
    const operatorRpc = async (name: string, args: Record<string, unknown>) => {
      const { data, error } = await db.rpc(name, args);
      if (error) {
        const [message, status] = sqlErrors[error.message] ??
          (error.code === "42501" ? sqlErrors.FORBIDDEN : ["No se pudo completar. Inténtalo de nuevo.", 409]);
        throw new DomainError(error.message in sqlErrors ? error.message : "CONNECTOR_REJECTED", message, status);
      }
      return data as Record<string, unknown>;
    };
    const rpc = (type: string, extra: Record<string, unknown> = {}) =>
      operatorRpc("pms_connector", {
        command: { type, organizationId, propertyId: cmd.propertyId, ...extra },
      });
    const externalCalendar = (raw: string) => {
      const url = normalizeCalendarUrl(raw);
      const target = URL.canParse(url) ? new URL(url) : null;
      invariant(
        target?.origin !== origin && !/^\/api\/(?:cala\/)?ical(?:\/|$)/i.test(target?.pathname ?? ""),
        "OWN_CALENDAR",
        "Ese es el enlace de CALA. Aquí va el enlace que te da la OTA (el de exportar su calendario).",
        422,
      );
      return url;
    };
    const sender = async () => {
      const [s, otaAddress] = await Promise.all([
        storedSender(cmd.propertyId).catch(() => null),
        otaRecipient(cmd.propertyId).catch(() => null),
      ]);
      // otaAddress: where the OTAs write to; replies from any other mailbox are dropped by them.
      return s ? { email: s.email, host: s.host, verifiedAt: s.verifiedAt, otaAddress } : null;
    };
    const exportUrl = (token: string) => `${origin}/api/cala/ical/?token=${token}`;

    switch (cmd.action) {
      case "state": {
        const state = await rpc("state");
        const setup = await mailSetup();
        const inbox = state.inbox as { localPart: string } | null;
        return NextResponse.json({
          ...state,
          inbox: inbox && setup.domain ? { ...inbox, address: inboxAddress(inbox.localPart, setup.domain) } : inbox,
          // Owners and admins can set up receiving themselves (mail.reception).
          mail: { ready: setup.apiKey && setup.receiving && setup.webhook, canSetup: access.member.role_key === "owner" || access.member.role_key === "admin" },
          sender: await sender(),
        });
      }
      case "calendar.inspect": {
        await rpc("state"); // permission gate before the server fetches anything
        const url = externalCalendar(cmd.url);
        const events = parseOtaCalendar(await fetchCalendar(url));
        const today = new Date().toISOString().slice(0, 10);
        const current = events.filter((e) => !e.cancelled && e.departure >= today);
        const sorted = current.sort((a, b) => a.arrival.localeCompare(b.arrival));
        const bookings = sorted.filter((e) => e.kind === "reservation").length;
        return NextResponse.json({
          ok: true,
          detected: providerForUrl(url),
          total: events.length,
          upcoming: bookings,
          // "Airbnb (Not available)" marks: they close dates, but are not bookings.
          marks: sorted.length - bookings,
          sample: sorted.slice(0, 8).map(({ arrival, departure, summary, kind }) => ({ arrival, departure, summary, mark: kind === "unavailable" })),
        });
      }
      case "calendar.connect": {
        await rpc("state");
        const url = externalCalendar(cmd.url);
        const feed = parseOtaCalendar(await fetchCalendar(url)); // proven readable before saving
        const link = await rpc("calendar.link", { unitId: cmd.unitId, provider: cmd.provider, url });
        const result = await syncCalendarLink(String(link.id), { url, feed });
        return NextResponse.json({ id: link.id, ...result });
      }
      case "calendar.sync": {
        assertWritable(access);
        const { data, error } = await db.rpc("pms_calendar_sync_check", { org: organizationId, prop: cmd.propertyId, link: cmd.linkId });
        if (error?.code === "42501" || error?.message === "FORBIDDEN")
          throw new DomainError("FORBIDDEN", sqlErrors.FORBIDDEN[0], 403);
        if (error) throw new DomainError("CALENDAR_UNAVAILABLE", "No pudimos comprobar la conexión. Inténtalo de nuevo.", 503);
        invariant(data === true, "NOT_FOUND", "La conexión de calendario ya no existe.", 404);
        const result = await syncCalendarLink(cmd.linkId);
        if (result.retryAfter) {
          return NextResponse.json(
            { code: "CALENDAR_SYNC_COOLDOWN", message: result.error },
            { status: 429, headers: { "Retry-After": String(result.retryAfter) } },
          );
        }
        return NextResponse.json(result);
      }
      case "calendar.closed": {
        assertWritable(access);
        const result = await operatorRpc("pms_calendar_closed_dates", {
          org: organizationId, prop: cmd.propertyId, link: cmd.linkId, enabled: cmd.enabled,
        });
        return NextResponse.json(result);
      }
      case "calendar.unlink": {
        const result = await rpc("calendar.unlink", { id: cmd.linkId });
        return NextResponse.json(result);
      }
      case "calendar.export": {
        const r = await rpc("calendar.export", { unitId: cmd.unitId, provider: cmd.provider, rotate: cmd.rotate ?? false });
        const token = String(r.token);
        // Self-test: the feed must answer with a valid calendar before the user pastes it.
        const calendar = await publicCalendar(request, token);
        return NextResponse.json({
          url: exportUrl(token),
          events: calendar.events.filter((e) => e.exportable && !e.cancelled).length,
        });
      }
      case "inbox.enable": {
        const setup = await mailSetup();
        invariant(setup.apiKey && setup.receiving && setup.webhook, "MAIL_NOT_READY", INBOX_NOT_READY, 409);
        const r = await rpc("inbox.enable");
        return NextResponse.json({ localPart: r.localPart, address: inboxAddress(String(r.localPart), setup.domain) });
      }
      case "mail.reception": {
        mailAdmin(access.member.role_key);
        await rpc("state"); // channel.manage required
        return NextResponse.json({ ...(await reception(inboundUrl(request))), endpoint: inboundUrl(request) });
      }
      case "mail.connect": {
        mailAdmin(access.member.role_key);
        assertWritable(access);
        await rpc("state");
        const result = await configureMail(cmd.domain, inboundUrl(request));
        return NextResponse.json({ ok: true, ...result, reception: await reception(inboundUrl(request)) });
      }
      case "inbox.selftest": {
        assertWritable(access);
        const state = await rpc("state"); // channel.manage required
        const inbox = state.inbox as { localPart: string } | null;
        const setup = await mailSetup();
        invariant(Boolean(inbox && setup.domain), "NO_INBOX", INBOX_NOT_READY, 409);
        return NextResponse.json(await sendSelfTest(inboxAddress(inbox!.localPart, setup.domain)));
      }
      case "sender.connect": {
        assertWritable(access);
        await rpc("state"); // channel.manage required
        const preset = smtpPreset(cmd.email);
        const host = cmd.host ?? preset?.host;
        const port = cmd.port ?? preset?.port ?? 587;
        invariant(
          Boolean(host),
          "SMTP_HOST_REQUIRED",
          "No reconocemos ese correo. Abre «Ajustes avanzados» y escribe el servidor de salida que indica tu proveedor.",
          422,
        );
        const password = cmd.password.replace(/\s+/g, "");
        const { data: property } = await db.from("properties").select("name").eq("id", cmd.propertyId).maybeSingle();
        const config = { email: cmd.email, host: host!, port, username: cmd.email, password };
        await proveSender(config, String((property as { name?: string } | null)?.name ?? "CALA"));
        const { error } = await db.rpc("pms_mail_sender", {
          command: {
            type: "save",
            organizationId,
            propertyId: cmd.propertyId,
            email: config.email,
            host: config.host,
            port: config.port,
            username: config.username,
            secret: sealSecret(password),
          },
        });
        if (error) throw new DomainError("SAVE_FAILED", "Se comprobó el correo pero no se pudo guardar. Inténtalo de nuevo.", 503);
        return NextResponse.json({ ok: true, sender: await sender() });
      }
      case "sender.remove": {
        const { error } = await db.rpc("pms_mail_sender", {
          command: { type: "remove", organizationId, propertyId: cmd.propertyId },
        });
        if (error) throw new DomainError("CONNECTOR_REJECTED", sqlErrors.FORBIDDEN[0], 403);
        return NextResponse.json({ ok: true });
      }
      case "inbox.list":
        return NextResponse.json({ ...(await rpc("inbox.list")), sender: await sender() });
      case "thread.reply": {
        // With the host's mailbox connected, CALA e-mails the OTA's reply
        // address from it right away; otherwise the reply is copied and sent
        // inside the OTA (copy + open) and CALA only records it.
        const direct = !cmd.manual && Boolean(await sender());
        const r = await rpc("thread.reply", { threadId: cmd.threadId, body: cmd.body, manual: !direct });
        if (!direct) return NextResponse.json(r);
        const delivery = await deliverReplies({ only: String(r.id), max: 1 });
        const failure = delivery.failures[String(r.id)] ?? null;
        return NextResponse.json({ ...r, status: failure ? "failed" : delivery.sent ? "sent" : "queued", failure });
      }
      case "thread.note":
        return NextResponse.json(await rpc("thread.note", { threadId: cmd.threadId, body: cmd.body }));
      case "thread.cancel":
        return NextResponse.json(await rpc("thread.cancel", { id: cmd.messageId }));
      case "thread.update": {
        const { action: _a, propertyId: _p, ...rest } = cmd;
        void _a;
        void _p;
        return NextResponse.json(await rpc("thread.update", rest));
      }
    }
  } catch (error) {
    return failure(error);
  }
}
