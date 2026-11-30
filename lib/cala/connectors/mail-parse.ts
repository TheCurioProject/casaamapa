import type { CalendarProvider } from "./ical-feed";
import { otaGuestMessage, tidyLines } from "./ota-text";

export type MailKind = "message" | "forwarding" | "bounce" | "other";
export interface ParsedMail {
  kind: MailKind;
  provider: CalendarProvider | null;
  replyTo: string | null;
  guestName: string | null;
  externalCode: string | null;
  /** Link that opens this conversation inside the OTA. */
  threadUrl: string | null;
  subject: string;
  body: string;
  summary: string;
}
export interface IncomingMail {
  from: string;
  subject: string;
  text: string | null;
  html: string | null;
  replyTo: string[] | null;
  headers?: Record<string, string> | null;
}

// Whole domains only: "airbnb.otra-cosa.com" and "miexpediapartnercentral.com" are
// not the OTA, and replies to guests must never leave for an address like those.
const providerDomains: [RegExp, CalendarProvider][] = [
  [/@([a-z0-9-]+\.)*airbnb\.(com|cat|[a-z]{2}|com?\.[a-z]{2})(?![a-z0-9.-]*[a-z0-9])/i, "airbnb"],
  [/@([a-z0-9-]+\.)*booking\.com\b/i, "booking"],
  [/@([a-z0-9-]+\.)*(vrbo|homeaway)\.com\b/i, "vrbo"],
  [/@([a-z0-9-]+\.)*(expedia|expediamail|expediapartnercentral|hotels)\.com\b/i, "expedia"],
];
/** Relay addresses that deliver a reply into the OTA conversation. */
const relayDomains =
  /@((reply|[a-z0-9-]+\.reply)\.airbnb\.com|(mchat|guest|property)\.booking\.com|messages\.(homeaway|vrbo)\.com|([a-z0-9-]+\.)*expediapartnercentral\.com|m\.expediamail\.com)$/i;
export const isRelayAddress = (value: string) => relayDomains.test(address(value));

/** Without <style> and <script> blocks, in one pass whatever the e-mail looks like. */
function withoutBlocks(html: string) {
  let out = "";
  const open = /<(style|script)\b/gi;
  for (let at = 0; ; ) {
    open.lastIndex = at;
    const start = open.exec(html);
    if (!start) return out + html.slice(at);
    out += html.slice(at, start.index);
    const close = new RegExp(`</${start[1]}\\s{0,20}>`, "gi");
    close.lastIndex = start.index;
    const end = close.exec(html);
    if (!end) return out;
    at = end.index + end[0].length;
  }
}

export function htmlToText(html: string) {
  return withoutBlocks(html.slice(0, 500_000))
    .replace(/[ \t]{2,}/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const address = (value: string) =>
  (/<([^>]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase();
const displayName = (value: string) =>
  (/^\s*"?([^"<]+?)"?\s*</.exec(value)?.[1] ?? "").trim();

function detectProvider(text: string): CalendarProvider | null {
  return providerDomains.find(([re]) => re.test(text))?.[1] ?? null;
}
/**
 * Links to the OTA's own site. A notice forwarded from a script or by hand may
 * carry no OTA address at all (no "From: Airbnb <…>" line), only its links.
 */
const providerSites: [RegExp, CalendarProvider][] = [
  [/https:\/\/([a-z0-9-]+\.)*airbnb\.(com|cat|[a-z]{2}|com?\.[a-z]{2})\//i, "airbnb"],
  [/https:\/\/([a-z0-9-]+\.)*booking\.com\//i, "booking"],
  [/https:\/\/([a-z0-9-]+\.)*(vrbo|homeaway)\.com\//i, "vrbo"],
  [/https:\/\/([a-z0-9-]+\.)*(expedia|expediapartnercentral)\.com\//i, "expedia"],
];
function detectSite(text: string): CalendarProvider | null {
  return providerSites.find(([re]) => re.test(text))?.[1] ?? null;
}

function guestFrom(fromName: string, subject: string): string | null {
  const via = /^(.+?)\s*(?:\(|-)?\s*(?:via|vía|through|a través de)\s+(airbnb|booking\.com|vrbo|expedia)\)?$/i.exec(fromName);
  if (via) return via[1].trim();
  const patterns = [
    /(?:message|mensaje|consulta|inquiry|pregunta) (?:from|de) ([^,:|–-]+?)(?:\s+(?:about|sobre|para|for)\b|[,:|–-]|$)/i,
    /^(?:re:\s*)?([^,:|]+?) (?:sent you a message|te envió un mensaje|te ha enviado un mensaje|has sent you a message)/i,
    /(?:reservation|reserva|booking) (?:for|de|con) ([^,:|–-]+?)(?:\s+(?:at|en)\b|[,:|–-]|$)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(subject);
    if (m && m[1].length <= 60 && !/airbnb|booking|vrbo|expedia/i.test(m[1])) return m[1].trim();
  }
  if (fromName && !/airbnb|booking|vrbo|expedia|homeaway|noreply|no-reply/i.test(fromName)) return fromName;
  return null;
}

const threadLinks: Record<CalendarProvider, RegExp | null> = {
  airbnb: /^https:\/\/(www\.)?airbnb\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})\/(hosting\/(inbox|thread|messages)|messaging|z\/q|guest\/messages)[^\s"'<>)]*/i,
  booking: /^https:\/\/admin\.booking\.com\/[^\s"'<>)]*(messag|inbox|reservation)[^\s"'<>)]*/i,
  vrbo: /^https:\/\/(www\.)?vrbo\.com\/(p\/|supply\/|traveler\/)?[^\s"'<>)]*(inbox|conversation|messag)[^\s"'<>)]*/i,
  expedia: /^https:\/\/apps\.expediapartnercentral\.com\/[^\s"'<>)]*(messag|inbox|conversation)[^\s"'<>)]*/i,
  other: null,
};
/** The OTA link that opens the conversation (from the e-mail's buttons). */
export function threadUrlFrom(provider: CalendarProvider | null, html: string | null, text: string) {
  const re = provider ? threadLinks[provider] : null;
  if (!re) return null;
  const urls = [
    ...(html?.match(/href\s*=\s*["']([^"']+)["']/gi) ?? []).map((h) => h.replace(/^href\s*=\s*["']|["']$/gi, "")),
    ...(text.match(/https:\/\/[^\s"'<>)\]]+/g) ?? []),
  ].map((u) => u.replace(/&amp;/g, "&"));
  let hit = urls.find((u) => re.test(u));
  // Airbnb adds per-e-mail tracking parameters: without them every notice of
  // one conversation carries the same link, so they land in the same thread.
  if (hit && provider === "airbnb") hit = hit.split(/[?#]/)[0];
  return hit && hit.length <= 1000 ? hit : null;
}

function codeFrom(provider: CalendarProvider | null, text: string): string | null {
  if (provider === "airbnb") return /\bHM[A-Z0-9]{8}\b/.exec(text)?.[0] ?? null;
  if (provider === "booking")
    return /(?:reserva|booking|confirmation|confirmación|reservation)[^\d\n]{0,40}(\d{9,11})\b/i.exec(text)?.[1] ?? null;
  if (provider === "vrbo") return /\bHA-[A-Z0-9]{6,8}\b/.exec(text)?.[0] ?? null;
  if (provider === "expedia") return /(?:itinerary|itinerario|reservation id)[^\d\n]{0,30}(\d{8,14})\b/i.exec(text)?.[1] ?? null;
  return null;
}

/** Keeps the guest's words: drops quoted history, signatures and OTA footers. */
export function cleanMessage(text: string) {
  const out: string[] = [];
  for (const line of tidyLines(text)) {
    if (/^(on|el) .{6,120}(wrote|escribió):$/i.test(line)) break;
    if (/^-{2,}\s*(original message|mensaje original|forwarded message|mensaje reenviado)/i.test(line)) {
      out.length = 0; // forwarded by hand: the OTA e-mail starts below
      continue;
    }
    if (/^(de|from|para|to|asunto|subject|fecha|date|sent|enviado):\s/i.test(line) && out.length < 8) continue;
    if (line.startsWith(">")) continue;
    if (/^(reply|responder|respond|ver mensaje|view message|send a message)\b/i.test(line)) continue;
    if (/(airbnb, inc|airbnb ireland|booking\.com b\.v|unsubscribe|darte de baja|privacy policy|política de privacidad|this email was sent|este correo|get the app|descarga la app)/i.test(line))
      break;
    if (/^https?:\/\/\S+$/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 8000);
}

/** Classifies an e-mail that reached a CALA relay address. */
export function parseInbound(mail: IncomingMail): ParsedMail {
  const text = (mail.text?.trim() || (mail.html ? htmlToText(mail.html) : "")).slice(0, 200000);
  const from = (mail.from ?? "").slice(0, 400);
  const fromAddress = address(from);
  const subject = (mail.subject ?? "").trim().slice(0, 300);
  const base = { subject, replyTo: null, guestName: null, externalCode: null, threadUrl: null, body: "", provider: null };

  if (/forwarding-noreply@google\.com/i.test(fromAddress) || /(forwarding confirmation|confirmación de reenvío|confirmar el reenvío)/i.test(subject)) {
    const code = /(?:confirmation code|código de confirmación)\D{0,12}(\d{6,12})/i.exec(text)?.[1] ?? /\b(\d{9})\b/.exec(text)?.[1] ?? "";
    const link = /(https:\/\/(?:mail-settings\.google\.com|mail\.google\.com)\/\S+)/.exec(text)?.[1] ?? "";
    return { ...base, kind: "forwarding", summary: JSON.stringify({ code, link }) };
  }
  // Other mailboxes ask the same question: only links to the mailbox's own site are shown.
  const mailbox = /@(?:[a-z0-9-]+\.)*(yahoo|zoho|icloud)\.com$/.exec(fromAddress)?.[1];
  if (mailbox && /forward|reenv/i.test(subject) && /verif|confirm/i.test(subject)) {
    const link = new RegExp(`https://(?:[a-z0-9-]+\\.)*${mailbox}\\.com/[^\\s"'<>)\\]]+`, "i").exec(`${text}\n${mail.html ?? ""}`)?.[0] ?? "";
    const code = /(?:code|c[oó]digo)\D{0,20}(\d{4,10})\b/i.exec(text)?.[1] ?? "";
    if (link || code) return { ...base, kind: "forwarding", summary: JSON.stringify({ code, link: link.replace(/&amp;/g, "&") }) };
  }
  if (/^(mailer-daemon|postmaster)@/i.test(fromAddress) || /(undeliverable|delivery status notification|could not be delivered|no se pudo entregar|returned mail|mensaje no entregado|couldn.t deliver|no pudimos entregar)/i.test(subject)) {
    const relay = /[a-z0-9._%+-]+@((?:[a-z0-9-]+\.)?reply\.airbnb\.com|(?:mchat|guest|property)\.booking\.com|messages\.(?:homeaway|vrbo)\.com|(?:[a-z0-9-]+\.)?expediapartnercentral\.com|m\.expediamail\.com)/i.exec(text)?.[0] ?? null;
    return { ...base, kind: "bounce", replyTo: relay?.toLowerCase() ?? null, summary: cleanMessage(text).slice(0, 400) || subject };
  }

  // Auto-forwarding keeps the OTA as sender; manual forwarding puts it in the body.
  const provider = detectProvider(fromAddress) ?? detectProvider(text.slice(0, 4000)) ?? detectSite(`${text.slice(0, 4000)}\n${(mail.html ?? "").slice(0, 20000)}`);
  if (!provider) return { ...base, kind: "other", summary: subject || cleanMessage(text).slice(0, 200) };
  const replies = [...(mail.replyTo ?? []), from, ...(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])]
    .map(address)
    .filter((a) => relayDomains.test(a));
  const guest = otaGuestMessage(text);
  // No guest words and no relay to answer: an OTA security or marketing e-mail.
  if (!guest && !replies.length) return { ...base, provider, kind: "other", summary: subject || cleanMessage(text).slice(0, 200) };
  const fromName = displayName(from);
  const body = guest?.message ?? cleanMessage(text);
  return {
    kind: "message",
    provider,
    replyTo: replies[0] ?? null,
    guestName: guest?.guestName ?? guestFrom(fromName, subject),
    externalCode: codeFrom(provider, `${subject}\n${text}`),
    threadUrl: threadUrlFrom(provider, mail.html, text),
    subject,
    body: body || subject || "(Mensaje sin texto)",
    summary: (body || subject).slice(0, 200),
  };
}

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").trim();

/** Links a message to one CALA reservation when the match is unambiguous. */
export function matchReservation(
  parsed: ParsedMail,
  reservations: { id: string; code: string; source: string; guest: string; arrival: string; departure: string }[],
  sourceProvider: (source: string) => string | null,
) {
  if (parsed.externalCode) {
    const byCode = reservations.filter((r) => r.code.toUpperCase().includes(parsed.externalCode!.toUpperCase()));
    if (byCode.length === 1) return byCode[0].id;
  }
  if (!parsed.guestName) return null;
  const first = norm(parsed.guestName).split(" ")[0];
  if (!first || first.length < 2) return null;
  const today = new Date().toISOString().slice(0, 10);
  const candidates = reservations.filter(
    (r) =>
      sourceProvider(r.source) === parsed.provider &&
      r.departure >= today &&
      norm(r.guest).split(" ").includes(first),
  );
  return candidates.length === 1 ? candidates[0].id : null;
}
