import { codeOf, COMMON, countryOf, DIAL, sizeOf } from "./dial-codes";

/**
 * Puts what a person types into the format the system needs: "55 1234 5678" →
 * "+525512345678", "Ana@Gmial,com" → "ana@gmail.com", "$1,500 MXN" → "1500".
 *
 * Rule for all of them: what can't be understood with certainty comes back as it
 * was written (trimmed), so the usual validation explains it. Never guess data.
 */

const CODES = new Set(Object.values(COMMON).map(([code]) => code));
/** Countries where the leading 0 belongs to the number. */
const KEEPS_ZERO = new Set(["IT", "SM", "VA"]);
export const E164 = /^\+[1-9]\d{6,14}$/;

/** International number (E.164). Without a code, it is a number of `country`. */
export function formatPhone(raw: string, country = "MX"): string {
  const text = raw.normalize("NFKC").trim();
  // An extension can't be stored in a phone number: better to say so.
  if (/(ext|x|#)\.?\s*\d+$/i.test(text)) return text;
  const clean = text.replace(/\(0\)/g, "").replace(/[^\d+]/g, "").replace(/^\+*00/, "+");
  let digits = clean.replace(/\D/g, "");
  if (!digits) return text;
  if (clean.startsWith("+")) {
    // Mexico's old mobile prefix: +52 1 55… is +52 55… since 2019.
    if (/^521\d{10}$/.test(digits)) digits = "52" + digits.slice(3);
    const full = `+${digits}`;
    const code = codeOf(digits),
      size = sizeOf(code);
    return E164.test(full) && (size ? digits.length === code.length + size : digits.length >= code.length + 5) ? full : text;
  }
  // Without a known country only ten digits are read, as Mexico's.
  const [code, size] = DIAL[country] ?? (digits.length === 10 ? DIAL.MX : ["", undefined]);
  if (!code) return text;
  if (code === "52") digits = digits.replace(/^(?:044|045|01)(?=\d{10}$)/, "").replace(/^521(?=\d{10}$)/, "52");
  const national = KEEPS_ZERO.has(country) ? digits : digits.replace(/^0+/, "");
  let full = "";
  if (size) {
    if (national.length === size) full = code + national;
    else if (national.length === code.length + size && national.startsWith(code)) full = national;
    // Longer than any number of the country: the code was typed without the "+".
    else if (national.length > size && [1, 2, 3].some((n) => CODES.has(national.slice(0, n)) && national.length >= n + 8))
      full = national.length === 11 || !national.startsWith("1") ? national : "";
  } else if (national.startsWith(code) && national.length >= code.length + 8) full = national;
  else if (national.length >= 6) full = code + national;
  return E164.test(`+${full}`) ? `+${full}` : text;
}

/** The same number with spaces, for the ones guests read: "+52 322 123 4567". */
export function formatPhoneSpaced(raw: string, country = "MX"): string {
  const full = formatPhone(raw, country);
  if (!E164.test(full)) return full;
  const digits = full.slice(1);
  const code = codeOf(digits);
  return code ? `+${code} ${groupDigits(digits.slice(code.length))}` : full;
}
function groupDigits(rest: string) {
  const groups = rest.length === 10 ? [rest.slice(0, 3), rest.slice(3, 6), rest.slice(6)] : (rest.match(/\d{1,3}(?=(?:\d{3})*$)/g) ?? [rest]);
  return groups.join(" ");
}

/**
 * A phone as the country selector shows it: "+523221234567" → MX and
 * "322 123 4567". Without a readable code, `country` is "" and the text stays.
 */
export function splitPhone(raw: string): { country: string; national: string } {
  const full = formatPhone(raw);
  if (!/^(\+|00)/.test(raw.trim()) || /[a-z#]/i.test(full)) return { country: "", national: raw.trim() };
  const digits = full.replace(/^00/, "").replace(/\D/g, "");
  const country = countryOf(digits);
  if (!country) return { country: "", national: raw.trim() };
  const national = digits.slice(DIAL[country][0].length);
  return { country, national: E164.test(full) ? groupDigits(national) : national };
}

/**
 * The chosen country plus the number typed beside it, as E.164. One that is too
 * short or too long comes back with a space ("+52 55123"), so it never passes
 * for a valid phone.
 */
export function joinPhone(country: string, national: string): string {
  const typed = national.normalize("NFKC").trim();
  if (/^(\+|00)/.test(typed)) return formatPhone(typed, country);
  let digits = typed.replace(/\D/g, "");
  if (!digits) return "";
  const [code, size] = DIAL[country] ?? DIAL.MX;
  if (code === "52") digits = digits.replace(/^(?:044|045|01|521)(?=\d{10}$)/, "");
  if (!KEEPS_ZERO.has(country)) digits = digits.replace(/^0+/, "");
  // Some browsers fill the whole number in, with its code and without the "+".
  if (size && digits.length === code.length + size && digits.startsWith(code)) digits = digits.slice(code.length);
  const full = `+${code}${digits}`;
  return (size ? digits.length === size : digits.length >= 5) && E164.test(full) ? full : `+${code} ${digits}`;
}

/** Slips of the best known mail services. Only exact ones: a real domain is never changed. */
const DOMAINS: Record<string, string> = {};
for (const [good, bad] of Object.entries({
  "gmail.com": "gmial.com gmai.com gmal.com gamil.com gmil.com gmaill.com gnail.com gmail.con gmail.cm gmail.om gmail.comm gmail.com.mx gmail",
  "hotmail.com": "hotmial.com hotmal.com hotmai.com hotmil.com hotamil.com hormail.com hotmaill.com hotmail.con hotmail.cm hotmail",
  "outlook.com": "outlok.com outloo.com outlook.con outlook.cm outllok.com outlook",
  "yahoo.com": "yaho.com yahooo.com yahoo.con yahoo.cm yahoo",
  "icloud.com": "iclod.com icoud.com iclud.com icloud.con icloud.cm icloud",
}))
  for (const name of bad.split(" ")) DOMAINS[name] = good;

export function formatEmail(raw: string): string {
  const text = raw.normalize("NFKC").trim();
  const inside = /<([^<>\s]+@[^<>\s]+)>/.exec(text)?.[1] ?? text;
  const email = inside
    .replace(/^mailto:/i, "")
    .replace(/\s+/g, "")
    .replace(/[.,;:]+$/, "")
    .toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1) return text;
  const domain = email.slice(at + 1).replace(/,/g, ".").replace(/\.{2,}/g, ".");
  return `${email.slice(0, at)}@${DOMAINS[domain] ?? domain}`;
}

/**
 * Plain decimal with a point and no thousands: "$1,500.50 MXN" → "1500.50",
 * "1.500,50" → "1500.50". Amounts have two decimals at most, so three digits
 * after the only separator are thousands.
 */
export function formatMoney(raw: string): string {
  const text = raw.trim();
  const n = text
    .normalize("NFKC")
    .replace(/^(?:mxn|mx|usd|us|eur)(?=[\s$€\d])/i, "")
    .replace(/(?:mxn|usd|eur|pesos?|d[oó]lares|euros?|%|\/-)\.?$/i, "")
    .replace(/[$€\s']/g, "");
  if (/^\d+(?:[.,]\d{1,2})?$/.test(n)) return n.replace(",", ".");
  if (/^\d+[.,]$/.test(n)) return n.slice(0, -1);
  if (/^[.,]\d{1,2}$/.test(n)) return "0." + n.slice(1);
  const grouped = /^([1-9]\d{0,2})((?:,\d{3})+|(?:\.\d{3})+)(?:([.,])(\d{1,2}))?$/.exec(n);
  if (!grouped || grouped[3] === grouped[2][0]) return text;
  return grouped[1] + grouped[2].replace(/[.,]/g, "") + (grouped[4] ? "." + grouped[4] : "");
}

const PARTICLES = new Set(["de", "del", "la", "las", "los", "y", "e", "da", "das", "do", "dos", "di", "van", "von", "der", "den"]);
/** Capitals for names written all in lower or all in upper case; "McDonald" stays. */
export function formatName(raw: string): string {
  const text = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  const lower = text.toLocaleLowerCase("es"),
    upper = text.toLocaleUpperCase("es");
  if (lower === upper || (text !== lower && (text !== upper || text.length <= 2))) return text;
  return lower
    .split(" ")
    .map((word, i) =>
      i > 0 && PARTICLES.has(word) ? word : word.replace(/(^|[-'’.])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toLocaleUpperCase("es")),
    )
    .join(" ");
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
let countries: Map<string, string> | undefined;
/** Country names in Spanish and English, built the first time one is typed. */
function countryNames() {
  if (countries) return countries;
  countries = new Map(
    Object.entries({
      eeuu: "US", eua: "US", usa: "US", estadosunidosdeamerica: "US", unitedstatesofamerica: "US", uk: "GB", inglaterra: "GB",
      england: "GB", escocia: "GB", scotland: "GB", granbretana: "GB", greatbritain: "GB", holanda: "NL", holland: "NL",
      mex: "MX", mejico: "MX", can: "CA", esp: "ES", fra: "FR", deu: "DE", ger: "DE", ita: "IT", gbr: "GB", col: "CO", arg: "AR",
      chl: "CL", per: "PE", bra: "BR", republicacheca: "CZ",
    }),
  );
  for (const locale of ["es", "en"]) {
    const names = new Intl.DisplayNames([locale], { type: "region", fallback: "none" });
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        const name = names.of(code);
        // Old codes ("UK", "SU") answer with today's name: keep today's code.
        if (name && new Intl.Locale(`und-${code}`).region === code && !countries.has(plain(name))) countries.set(plain(name), code);
      }
  }
  return countries;
}
/** Two-letter country code: "méxico" → "MX". */
export function formatCountry(raw: string): string {
  const text = raw.trim();
  const key = plain(text);
  if (!key) return text;
  if (key === "uk") return "GB";
  if (/^[a-z]{2}$/i.test(text)) return text.toUpperCase();
  return (key.length === 2 ? undefined : countryNames().get(key)) ?? text;
}

const LANGUAGES: Record<string, string> = {
  espanol: "es", castellano: "es", spanish: "es", ingles: "en", english: "en", frances: "fr", french: "fr", francais: "fr",
  aleman: "de", german: "de", deutsch: "de", italiano: "it", italian: "it", portugues: "pt", portuguese: "pt",
  holandes: "nl", neerlandes: "nl", dutch: "nl", polaco: "pl", polish: "pl", griego: "el", greek: "el", hungaro: "hu", hungarian: "hu",
  ruso: "ru", russian: "ru", japones: "ja", japanese: "ja", chino: "zh", chinese: "zh", coreano: "ko", korean: "ko",
};
/** Language tag: "Español" → "es", "es_mx" → "es-MX". */
export function formatLanguage(raw: string): string {
  const text = raw.trim();
  const named = LANGUAGES[plain(text)];
  if (named) return named;
  const tag = /^([a-z]{2,3})(?:[-_ ]([a-z]{2}))?$/i.exec(text);
  return tag ? tag[1].toLowerCase() + (tag[2] ? `-${tag[2].toUpperCase()}` : "") : text;
}

export const formatPostalCode = (raw: string) => raw.replace(/\s+/g, " ").trim().toUpperCase();

/** Complete link. `contact` also takes e-mails and phones (mailto:, tel:). */
export function formatUrl(raw: string, contact = false): string {
  const text = raw.trim().replace(/^<|>$/g, "");
  if (!text || text.includes("{{")) return text;
  const url = text.replace(/\s+/g, "");
  if (/^(?:mailto:|webcal:)/i.test(url)) return url;
  if (contact) {
    if (/^[^\s@/:]+@[^\s@/:]+$/.test(url)) return `mailto:${formatEmail(url)}`;
    const number = text.replace(/^tel:/i, "");
    if (/^[+\d][\d\s().-]{6,}$/.test(number)) {
      const phone = formatPhone(number);
      if (E164.test(phone)) return `tel:${phone}`;
    }
  }
  const scheme = /^(https?)(?::\/*|\/\/+)/i.exec(url);
  if (scheme) return `${scheme[1].toLowerCase()}://${url.slice(scheme[0].length)}`;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url)) return text;
  return /^(?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+\p{L}{2,}(?::\d+)?(?:[/?#].*)?$/iu.test(url) ? `https://${url}` : text;
}

/** Guest details before saving them, also when no field was left (autofill). */
export function formatGuest<T extends Record<string, unknown>>(guest: T): T {
  const country = formatCountry(String(guest.country ?? ""));
  const rules: Record<string, (v: string) => string> = {
    firstName: formatName,
    lastName: formatName,
    email: formatEmail,
    phone: (v) => formatPhone(v, country),
    country: () => country,
    language: formatLanguage,
    postalCode: formatPostalCode,
  };
  return Object.fromEntries(
    Object.entries(guest).map(([key, value]) => [key, typeof value === "string" && rules[key] ? rules[key](value) : value]),
  ) as T;
}

/** Why a guest's details can't be saved yet, or "" when they are fine. */
export function guestProblem(guest: { email?: unknown; phone?: unknown; country?: unknown }): string {
  const email = String(guest.email ?? "");
  const phone = String(guest.phone ?? "");
  if (email && !/^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/i.test(email)) return "Revisa el correo: debe ser como nombre@correo.com.";
  if (phone && !E164.test(phone)) return "Revisa el teléfono: faltan o sobran números para la lada elegida.";
  if (!/^[A-Z]{2}$/.test(String(guest.country ?? ""))) return "Revisa el país: escribe su nombre (México) o su código de dos letras (MX).";
  return "";
}
