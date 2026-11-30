import { Resend } from "resend";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { providerForSource } from "@/cala/domain/messaging/ota";
import { DomainError } from "@/cala/domain/shared/errors";
import { untyped } from "./calendar-sync";
import { isRelayAddress, matchReservation, parseInbound } from "./mail-parse";

type MailSettings = { domain?: string | null; webhookId?: string | null; webhookSecret?: string | null };

const resend = () => new Resend(process.env.RESEND_API_KEY);
const admin = () => untyped(supabaseAdminClient());

async function storedSettings(): Promise<MailSettings> {
  const { data } = await admin().rpc("pms_service_mail_settings");
  return (data ?? {}) as MailSettings;
}

/**
 * The relay only needs RESEND_API_KEY (already used for the site's e-mails).
 * The receiving domain and the webhook secret are saved by the owner from the
 * message assistant (Mensajes → Conectar mensajes); env vars still override
 * them if present.
 */
export async function mailSetup() {
  const saved = await storedSettings().catch(() => ({}) as MailSettings);
  const domain = (process.env.CALA_INBOUND_DOMAIN || saved.domain || "").trim().toLowerCase();
  const secret = (process.env.RESEND_WEBHOOK_SECRET || saved.webhookSecret || "").trim();
  return {
    apiKey: Boolean(process.env.RESEND_API_KEY?.trim()),
    domain,
    secret,
    receiving: Boolean(domain),
    webhook: Boolean(secret),
  };
}
export async function mailReady() {
  const s = await mailSetup();
  return s.apiKey && s.receiving && s.webhook;
}

export type ReceivingDomain = { name: string; receiving: boolean; verified: boolean };
/** What the owner sees about receiving mail (never a secret). */
export type Reception = {
  apiKey: boolean;
  ready: boolean;
  domain: string | null;
  domains: ReceivingDomain[];
  webhook: boolean;
  error: string | null;
};

/** Domains of the Resend account and whether their receiving record (MX) is verified. */
async function accountDomains(): Promise<ReceivingDomain[]> {
  const r = resend();
  const { data, error } = await r.domains.list();
  if (error) throw keyError(error.message);
  return Promise.all(
    (data?.data ?? []).map(async (d) => {
      const receiving = d.capabilities?.receiving === "enabled";
      if (!receiving) return { name: d.name.toLowerCase(), receiving, verified: false };
      const { data: detail } = await r.domains.get(d.id);
      const mx = detail?.records?.find((x) => x.record === "Receiving");
      return { name: d.name.toLowerCase(), receiving, verified: (mx?.status ?? d.status) === "verified" };
    }),
  );
}

export async function reception(endpoint: string): Promise<Reception> {
  const s = await mailSetup();
  const base = { apiKey: s.apiKey, ready: s.apiKey && s.receiving && s.webhook, domain: s.domain || null };
  if (!s.apiKey) return { ...base, domains: [], webhook: false, error: null };
  try {
    const [domains, hooks] = await Promise.all([accountDomains(), resend().webhooks.list()]);
    if (hooks.error) throw keyError(hooks.error.message);
    const webhook = (hooks.data?.data ?? []).some((h) => h.endpoint === endpoint && h.status === "enabled");
    return { ...base, domains, webhook: s.webhook && webhook, error: null };
  } catch (error) {
    return { ...base, domains: [], webhook: s.webhook, error: error instanceof DomainError ? error.message : "No pudimos consultar Resend." };
  }
}

function keyError(message: string) {
  return new DomainError(
    "RESEND_KEY",
    /restricted|permission|not allowed|sending access/i.test(message)
      ? "La clave de Resend solo permite enviar. En Resend → API Keys crea una con «Full access» y ponla en RESEND_API_KEY."
      : "Resend no aceptó la clave (RESEND_API_KEY). Revísala en Resend → API Keys.",
    422,
  );
}

/**
 * Saves the receiving domain and creates (or recreates) the webhook that points
 * to this site, keeping its signing secret. CALA's team only.
 */
export async function configureMail(rawDomain: string, endpoint: string) {
  if (!process.env.RESEND_API_KEY?.trim())
    throw new DomainError("RESEND_KEY", "Falta RESEND_API_KEY en las variables de entorno de Vercel.", 422);
  if (!endpoint.startsWith("https://"))
    throw new DomainError("INVALID_SITE", "Esto se conecta desde el sitio publicado (https://www.casaamapa.com), no desde tu computadora.", 422);
  const domain = rawDomain.trim().toLowerCase().replace(/^.*@/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new DomainError("INVALID_DOMAIN", "Escribe un dominio, por ejemplo mensajes.casaamapa.com.", 422);
  // The OTAs see this domain in the forwarding address: Resend's own one is not offered.
  if (domain.endsWith(".resend.app"))
    throw new DomainError("INVALID_DOMAIN", "Usa un dominio tuyo, por ejemplo mensajes.casaamapa.com.", 422);
  const found = (await accountDomains()).find((d) => d.name === domain);
  if (!found?.receiving)
    throw new DomainError("DOMAIN_NOT_RECEIVING", `«${domain}» no tiene la recepción activada en Resend → Domains.`, 422);
  if (!found.verified)
    throw new DomainError("DOMAIN_NOT_RECEIVING", `Resend aún no verifica el registro MX de «${domain}». Revísalo en el DNS de tu dominio e inténtalo en unos minutos.`, 422);
  const r = resend();
  const { data: hooks, error: listError } = await r.webhooks.list();
  if (listError) throw keyError(listError.message);
  for (const hook of hooks?.data ?? []) if (hook.endpoint === endpoint) await r.webhooks.remove(hook.id);
  const { data: created, error } = await r.webhooks.create({
    endpoint,
    events: ["email.received"],
  });
  if (error || !created) throw keyError(error?.message ?? "");
  const { error: saveError } = await admin().rpc("pms_service_mail_settings_save", {
    new_domain: domain,
    new_webhook: created.id,
    new_secret: created.signing_secret,
  });
  if (saveError) throw new DomainError("SAVE_FAILED", "No se pudo guardar la configuración. Inténtalo de nuevo.", 503);
  return { domain };
}

export const inboxAddress = (localPart: string, domain: string) => `${localPart}@${domain}`;

export const INBOX_NOT_READY = "La recepción de mensajes aún no está activada. El propietario la activa en Mensajes → Conectar mensajes.";

/** Subject prefix of the self-test e-mail; the assistant looks for it in the received list. */
export const SELF_TEST_SUBJECT = "Prueba de conexión de CALA";

/**
 * End-to-end check without waiting for a guest: CALA sends a real e-mail to the
 * property's relay address. It only shows up in the received list after it went
 * through Resend receiving, the signed webhook and the database.
 */
export async function sendSelfTest(to: string) {
  if (!(await mailReady())) throw new DomainError("MAIL_NOT_READY", INBOX_NOT_READY, 409);
  const nonce = Math.random().toString(36).slice(2, 8).toUpperCase();
  // resend.dev only delivers to the Resend account's owner: never to the relay.
  const from = process.env.CALA_EMAIL_FROM || process.env.EMAIL_FROM || "Casa Amapa <no-reply@casaamapa.com>";
  const { error } = await resend().emails.send({
    from,
    to: [to],
    subject: `${SELF_TEST_SUBJECT} · ${nonce}`,
    text: `Correo automático de CALA para comprobar que la bandeja de mensajes recibe correos.\n\nCódigo: ${nonce}`,
  });
  if (error) {
    console.error("[CALA inbox] self-test:", error.message);
    throw new DomainError("SELF_TEST_SEND", "No pudimos enviar el correo de prueba. Inténtalo de nuevo en unos minutos.", 502);
  }
  return { nonce, sentAt: new Date().toISOString() };
}

/** Handles one `email.received` event for any CALA relay address. */
export async function receiveEmail(event: { email_id: string; to: string[]; received_for?: string[] }) {
  const { domain } = await mailSetup();
  const locals = [...(event.received_for ?? []), ...event.to]
    .map((a) => (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase())
    .filter((a) => a.endsWith("@" + domain))
    .map((a) => a.split("@")[0].split("+")[0]);
  const db = admin();
  const results = [];
  for (const localPart of [...new Set(locals)]) {
    const { data: owner } = await db.rpc("pms_service_inbox_owner", { local: localPart });
    if (!owner) continue;
    // Fetching it from Resend also proves the event refers to a real e-mail of this account.
    const { data: email, error } = await resend().emails.receiving.get(event.email_id);
    if (error || !email) throw new Error("received e-mail unavailable");
    const parsed = parseInbound({
      from: email.from,
      subject: email.subject,
      text: email.text,
      html: email.html,
      replyTo: email.reply_to,
      headers: email.headers,
    });
    const reservationId =
      parsed.kind === "message" ? matchReservation(parsed, owner.reservations ?? [], providerForSource) : null;
    // Auto-forwarding keeps the notice's To: the mailbox registered in the OTA.
    // Replies must leave from that same address or the OTA drops them.
    const ownerAddress =
      (email.to ?? [])
        .map((a) => (/<([^>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase())
        .find((a) => a.includes("@") && !a.endsWith("@" + domain) && !isRelayAddress(a)) ?? null;
    const { data } = await db.rpc("pms_service_inbound", {
      payload: {
        localPart,
        resendId: event.email_id,
        // A bounce only fails a reply when it names the OTA relay it was for:
        // other bounces in a forwarded mailbox are not about CALA.
        kind: parsed.kind === "bounce" && !parsed.replyTo ? "other" : parsed.kind,
        provider: parsed.provider,
        replyTo: parsed.replyTo,
        guestName: parsed.guestName,
        externalCode: parsed.externalCode,
        externalUrl: parsed.threadUrl,
        reservationId,
        subject: parsed.subject,
        body: parsed.body,
        summary: parsed.summary,
        from: email.from,
        messageId: email.message_id || email.headers?.["message-id"] || null,
        to: ownerAddress,
      },
    });
    results.push(data);
  }
  return results;
}
