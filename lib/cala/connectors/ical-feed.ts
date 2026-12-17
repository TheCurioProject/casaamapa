import { addDays, isDate } from "@/cala/domain/shared/dates";
import { isPublicAddress, resolvePublicHost } from "./public-address";
import { DomainError } from "@/cala/domain/shared/errors";

export type CalendarProvider = "airbnb" | "booking" | "expedia" | "vrbo" | "other";
export const calendarProviders: CalendarProvider[] = [
  "airbnb",
  "booking",
  "vrbo",
  "expedia",
  "other",
];

export interface OtaCalendarEvent {
  uid: string;
  arrival: string;
  departure: string;
  cancelled: boolean;
  summary: string;
  guestName?: string;
  /** The OTA's own booking code (Airbnb «HM…» from the reservation link), when there is exactly one. */
  externalCode?: string;
  /**
   * "reservation": a real booking, must close the dates in CALA.
   * "unavailable": the OTA only says "not bookable here" (Airbnb's
   * "Airbnb (Not available)"): nights the host closed (often sold elsewhere),
   * booking-window / notice rules, linked listings or dates CALA sent. It is
   * not a booking: the database decides which ones close the unit
   * (pms_service_calendar_apply), never on a house that has rooms.
   */
  kind: "reservation" | "unavailable";
  /**
   * The OTA itself says this is a booking (Airbnb "Reserved" with its
   * reservation link). Such events are never taken for an echo of dates CALA
   * closed (retreats), even when they fall inside them.
   */
  confirmed: boolean;
}

/** Only Airbnb tells bookings and availability marks apart in its feed. */
export function eventKind(uid: string, summary: string, description: string): OtaCalendarEvent["kind"] {
  const airbnb = /@airbnb\.[a-z.]+$/i.test(uid) || /^airbnb\b/i.test(summary);
  if (!airbnb) return "reservation";
  if (/reservation url|\/hosting\/reservations\//i.test(description)) return "reservation";
  return /not available|no disponible|unavailable|blocked/i.test(summary) ? "unavailable" : "reservation";
}

/** Airbnb names its real bookings and links them to the reservation. */
export function confirmedBooking(uid: string, summary: string, description: string) {
  const airbnb = /@airbnb\.[a-z.]+$/i.test(uid) || /^airbnb\b/i.test(summary);
  return airbnb && /reservation url|\/hosting\/reservations\//i.test(description);
}

/** Real bookings, without the availability marks. */
export const bookedEvents = (events: OtaCalendarEvent[]) => events.filter((e) => e.kind === "reservation");

const hostProviders: [RegExp, CalendarProvider][] = [
  [/(^|\.)airbnb\.(com|cat|[a-z]{2}|com?\.[a-z]{2})$/, "airbnb"],
  [/(^|\.)booking\.com$/, "booking"],
  [/(^|\.)(vrbo|homeaway|abritel|fewo-direkt|stayz|bookabach)\.(com|[a-z]{2}|com?\.[a-z]{2})$/, "vrbo"],
  [/(^|\.)(expedia|expediapartnercentral|hotels)\.(com|[a-z]{2}|com?\.[a-z]{2})$/, "expedia"],
];

/** Which OTA a calendar URL belongs to, from its host. */
export function providerForUrl(url: string): CalendarProvider | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return hostProviders.find(([re]) => re.test(host))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Identity of an OTA calendar regardless of the country domain it was copied
 * from (airbnb.com and airbnb.mx serve the same feed): used to detect that two
 * importers read the same calendar.
 */
export function calendarIdentity(raw: string) {
  const text = raw.trim().replace(/^webcal:\/\//i, "https://");
  try {
    const url = new URL(text);
    const provider = providerForUrl(text);
    const path = url.pathname.replace(/\/+$/, "") + url.search;
    return provider ? `${provider}:${path}` : `${url.hostname.toLowerCase()}${path}`;
  } catch {
    return text.replace(/\/+$/, "");
  }
}

function fail(code: string, message: string): never {
  throw new DomainError(code, message, 422);
}

/** Only public HTTPS hosts. Cloudflare enforces public routing on fetch. */
function calendarUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail("INVALID_CALENDAR_URL", "Eso no parece un enlace. Copia el enlace completo, empieza por https://");
  }
  if (url.protocol !== "https:")
    fail("INVALID_CALENDAR_URL", "El enlace debe empezar por https://");
  const host = url.hostname.replace(/\.$/, "");
  const literal = host.startsWith("[") || /^[\d.]+$/.test(host);
  if (url.username || url.password || url.port || !/[.:]/.test(host) ||
      /(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(host) ||
      (literal && !isPublicAddress(host.replace(/^\[|\]$/g, ""))))
    fail("INVALID_CALENDAR_URL", "El enlace no es un calendario público válido.");
  return { url, host, literal };
}

const downloadHeaders = {
  "User-Agent": "CALA-Calendar-Sync/1.0",
  Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1",
};

async function download(target: ReturnType<typeof calendarUrl>, signal: AbortSignal) {
  if (globalThis.navigator?.userAgent === "Cloudflare-Workers")
    return fetch(target.url, { redirect: "manual", signal, headers: downloadHeaders, cache: "no-store" });

  const address = target.literal ? null : await resolvePublicHost(target.host, signal);
  if (!target.literal && !address) fail("INVALID_CALENDAR_URL", "El enlace no es un calendario público válido.");
  const [{ request }, { Readable }] = await Promise.all([import("node:https"), import("node:stream")]);
  // Keep the URL hostname for HTTPS verification and Host while connecting to
  // the already checked IP. Each redirect goes through the same checks.
  return new Promise<Response>((resolve, reject) => {
    const req = request(target.url, {
      agent: false,
      signal,
      headers: { ...downloadHeaders, "Accept-Encoding": "identity" },
      ...(address ? {
        family: address.family,
        lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      } : {}),
    }, (res) => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers))
        if (typeof value === "string") headers.set(name, value);
      const status = res.statusCode ?? 502;
      if (status === 204 || status === 205 || status === 304) {
        res.destroy();
        resolve(new Response(null, { status, headers }));
        return;
      }
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

export function normalizeCalendarUrl(raw: string) {
  return raw.trim().replace(/^webcal:\/\//i, "https://");
}

/** Failures of the moment on the channel's side; anything else fails again. */
const passing = new Set([500, 502, 503, 504]);

/**
 * Downloads an iCal feed with redirects re-validated, a timeout and a size cap.
 * A passing failure is tried once more within the same 15 seconds.
 */
export async function fetchCalendar(raw: string): Promise<string> {
  const signal = AbortSignal.timeout(15000);
  const first = await readCalendar(raw, signal, true);
  if (first !== null) return first;
  await new Promise((resolve) => setTimeout(resolve, 600));
  return (await readCalendar(raw, signal, false))!;
}

/** The calendar, or null when the failure is worth another try. */
async function readCalendar(raw: string, signal: AbortSignal, again: boolean): Promise<string | null> {
  let target = calendarUrl(normalizeCalendarUrl(raw));
  try {
    for (let hop = 0; hop < 4; hop++) {
      const response = await download(target, signal);
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const next = response.headers.get("location");
        if (!next) fail("CALENDAR_UNREACHABLE", "El calendario redirige a una dirección vacía.");
        target = calendarUrl(new URL(next, target.url).toString());
        continue;
      }
      if (!response.ok || response.status === 206) {
        await response.body?.cancel();
        if (again && passing.has(response.status)) return null;
        if ([401, 403, 404, 410].includes(response.status))
          fail("CALENDAR_NOT_FOUND", "La OTA respondió que el enlace no existe o ya no es válido. Copia de nuevo el enlace de exportación.");
        fail("CALENDAR_UNREACHABLE", `El servidor del calendario respondió con un error (${response.status}). Inténtalo en unos minutos.`);
      }
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 3_000_000)
            fail("CALENDAR_TOO_LARGE", "El calendario es demasiado grande (más de 3 MB).");
          chunks.push(value);
        }
      } finally {
        await reader?.cancel().catch(() => {});
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    }
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (signal.aborted) fail("CALENDAR_TIMEOUT", "El calendario tardó más de 15 segundos en responder. Inténtalo de nuevo.");
    if (again) return null;
    fail("CALENDAR_UNREACHABLE", "No pudimos leer el calendario desde su servidor.");
  }
  fail("CALENDAR_UNREACHABLE", "El calendario redirige demasiadas veces.");
}

const dateOf = (value: string) => {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d|60)Z?)?$/i.exec(value);
  const date = match ? `${match[1]}-${match[2]}-${match[3]}` : "";
  return date && !date.startsWith("0000") && isDate(date) ? date : null;
};

const unsupported = (): never => fail("UNSUPPORTED_CALENDAR", "El calendario contiene eventos con fechas, recurrencias o duraciones no admitidas.");
const incomplete = (): never => fail("NOT_A_CALENDAR", "El calendario es inválido o llegó incompleto. Usa el enlace de exportación iCal.");
const bookingFields = new Set([
  "UID", "DTSTART", "DTEND", "DURATION", "SUMMARY", "DESCRIPTION", "STATUS", "TRANSP", "X-CALA-ORIGIN",
  "RRULE", "RDATE", "EXDATE", "EXRULE", "RECURRENCE-ID",
]);
const guestFields = ["X-GUEST-NAME", "X-BOOKING-GUEST-NAME", "X-RESERVATION-GUEST-NAME"];

const icalText = (value: string) =>
  value.replace(/\\([nN,;\\])/g, (_, char: string) => /n/i.test(char) ? "\n" : char);

function bookingGuest(fields: Map<string, string>, summary: string) {
  const description = icalText(fields.get("DESCRIPTION") ?? "");
  const named = /^(?:guest(?: name)?|nombre del hu[eé]sped|hu[eé]sped|nome do h[oó]spede)\s*:\s*([^\n]+)/im;
  const titled = /^(?:reservation|booking|reserved|reserva|reservad[oa])\s*(?:for\s+|para\s+|[:–—-]\s*)(.+)$/i;
  const withConfirmation = /^(.+?)\s+\([A-Z0-9]{5,24}\)$/;
  const candidates = [
    ...guestFields.map((name) => icalText(fields.get(name) ?? "")),
    named.exec(description)?.[1],
    named.exec(summary)?.[1],
    titled.exec(summary)?.[1],
    withConfirmation.exec(summary)?.[1],
  ];
  for (const candidate of candidates) {
    const name = candidate?.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
    if (name && name.length <= 120 && /^[\p{L}\p{M}][\p{L}\p{M} .,'’\p{Pd}]+$/u.test(name) &&
        !/^(?:guest|hu[eé]sped|reserved|reservad[oa]|not available|no disponible|unavailable|blocked|airbnb|booking|vrbo|expedia|unknown)$/i.test(name))
      return name;
  }
}

/**
 * Airbnb's feed carries no guest name, only the reservation link
 * (…/hosting/reservations/details/HMABCD1234). Its code is what ties the
 * event to Airbnb's e-mails. Anything but exactly one code is ignored.
 */
export function bookingCode(uid: string, summary: string, description: string) {
  const airbnb = /@airbnb\.[a-z.]+$/i.test(uid) || /^airbnb\b/i.test(summary);
  if (!airbnb) return undefined;
  const codes = new Set(
    [...icalText(description).matchAll(/\/hosting\/reservations\/(?:details\/)?(HM[A-Z0-9]{8})(?![A-Z0-9])/g)].map((m) => m[1]),
  );
  return codes.size === 1 ? [...codes][0] : undefined;
}

/** Reads a complete OTA snapshot before allowing any existing blocks to be released. */
export function parseOtaCalendar(text: string): OtaCalendarEvent[] {
  const events: OtaCalendarEvent[] = [];
  const seen = new Map<string, string>();
  const components: string[] = [];
  let closed = false;
  let version = false;
  let eventCount = 0;
  let fields = new Map<string, string>();
  for (const line of text.replace(/^\uFEFF/, "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const boundary = /^(BEGIN|END):([A-Z0-9-]+)$/i.exec(line);
    if (boundary?.[1].toUpperCase() === "BEGIN") {
      const component = boundary[2].toUpperCase();
      if (closed || (components.length === 0) !== (component === "VCALENDAR") ||
          (component === "VEVENT" && components.length !== 1)) incomplete();
      components.push(component);
      if (component === "VEVENT") fields = new Map();
      continue;
    }
    if (boundary?.[1].toUpperCase() === "END") {
      const component = components.pop();
      if (component !== boundary[2].toUpperCase()) incomplete();
      if (component === "VCALENDAR") closed = true;
      if (component !== "VEVENT") continue;
      eventCount++;

      const prop = (name: string) => fields.get(name) ?? "";
      const uid = prop("UID").trim();
      if (uid.endsWith("@cala.local") || prop("X-CALA-ORIGIN") === "CALA" || prop("TRANSP").toUpperCase() === "TRANSPARENT") continue;
      if (["RRULE", "RDATE", "EXDATE", "EXRULE", "RECURRENCE-ID"].some((name) => fields.has(name))) unsupported();
      const start = prop("DTSTART");
      const end = prop("DTEND");
      const arrival = dateOf(start);
      if (!arrival) return unsupported();
      let departure: string | null;
      if (fields.has("DTEND")) {
        if (fields.has("DURATION")) return unsupported();
        departure = dateOf(end);
        if (!departure || (start.length === 8) !== (end.length === 8) || start.toUpperCase() >= end.toUpperCase())
          return unsupported();
        if (departure === arrival) departure = addDays(arrival, 1);
      } else if (fields.has("DURATION")) {
        // Date-only stays can declare an explicit number of weeks or days.
        const duration = /^P(?:(\d{1,3})W|(\d{1,4})D)$/i.exec(prop("DURATION"));
        const days = duration ? Number(duration[1] ?? 0) * 7 + Number(duration[2] ?? 0) : 0;
        if (start.length !== 8 || days < 1 || days > 730) return unsupported();
        departure = addDays(arrival, days);
      } else {
        departure = addDays(arrival, 1);
      }
      if (!isDate(departure) || (Date.parse(departure) - Date.parse(arrival)) / 86400000 > 730)
        return unsupported();
      const key = uid || `${arrival}:${departure}`;
      const content = [arrival, departure, prop("STATUS").toUpperCase(), prop("SUMMARY")].join("|");
      // The same event twice is harmless; one UID with two contents is not.
      if (seen.get(key) === content) continue;
      if (seen.has(key) || key.length > 300 || /[\x00-\x1f\x7f]/.test(key)) return unsupported();
      seen.set(key, content);
      const summary = icalText(prop("SUMMARY")).slice(0, 120);
      const kind = eventKind(uid, summary, prop("DESCRIPTION"));
      const booked = kind === "reservation" && prop("STATUS").toUpperCase() !== "CANCELLED";
      const guestName = booked ? bookingGuest(fields, summary) : undefined;
      const externalCode = booked ? bookingCode(uid, summary, prop("DESCRIPTION")) : undefined;
      events.push({
        uid: key,
        arrival,
        departure,
        cancelled: prop("STATUS").toUpperCase() === "CANCELLED",
        summary,
        kind,
        ...(guestName ? { guestName } : {}),
        ...(externalCode ? { externalCode } : {}),
        confirmed: confirmedBooking(uid, summary, prop("DESCRIPTION")),
      });
      if (events.length > 3000) fail("CALENDAR_TOO_LARGE", "El calendario tiene más de 3000 eventos.");
      continue;
    }
    if (!components.length) incomplete();
    const property = /^([A-Z0-9-]+)(?:;(?:[^":]|"[^"]*")*)?:(.*)$/i.exec(line);
    if (!property || /^(BEGIN|END)$/i.test(property[1])) return incomplete();
    const name = property[1].toUpperCase();
    if (components.at(-1) === "VCALENDAR") {
      if (name === "VERSION") {
        if (version || property[2] !== "2.0") return incomplete();
        version = true;
      }
      // Scheduling messages carry updates to individual events, not a full feed.
      if (name === "METHOD" && property[2].toUpperCase() !== "PUBLISH") return unsupported();
    }
    if (components.at(-1) !== "VEVENT") continue;
    if (bookingFields.has(name)) {
      if (fields.has(name)) incomplete();
      fields.set(name, property[2]);
    } else if (guestFields.includes(name)) {
      // An ambiguous optional name should not invalidate an otherwise usable feed.
      fields.set(name, fields.has(name) ? "" : property[2]);
    }
  }
  if (!closed || components.length || (!eventCount && !version)) incomplete();
  return events;
}
