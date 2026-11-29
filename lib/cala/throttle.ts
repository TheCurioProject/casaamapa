import { createHmac } from "node:crypto";
import { DomainError } from "@/cala/domain/shared/errors";
import { serviceRpc } from "./service-rpc";

/**
 * Limits of attempts. Supabase limits by IP, but it sees Cloudflare's, so the
 * limits per account and per visitor are ours (migration
 * 20261208000000_security_hardening). Only keyed hashes reach the database.
 */
export type Limit = { key: string; max: number; seconds: number };

const MINUTE = 60, HOUR = 3600, DAY = 86400;

/** null when it cannot be trusted: only Cloudflare writes this header there. */
export function visitorOf(request: Request) {
  const ip = request.headers.get("cf-connecting-ip")?.trim().toLowerCase();
  if (!ip) return null;
  // One IPv6 subscriber has a whole /64.
  return ip.includes(":") ? expand(ip).slice(0, 4).join(":") : ip;
}
function expand(ip: string) {
  const [head, tail] = ip.split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  return tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
}

const hash = (key: string) =>
  createHmac("sha256", process.env.SUPABASE_SERVICE_ROLE_KEY || "cala").update(`cala-throttle:${key}`).digest("hex").slice(0, 48);

/**
 * Throws 429 when any limit is over. If the database cannot answer it lets the
 * request through: the limits that follow (Supabase's, the codes') still apply.
 */
export async function throttle(limits: Limit[]) {
  const wait = await serviceRpc<number>(
    "pms_service_throttle",
    { rules: limits.map((l) => ({ key: hash(l.key), max: l.max, seconds: l.seconds })) },
    5000,
  ).catch((error: Error) => {
    console.error("[CALA throttle]", error.message);
    return 0;
  });
  if (wait > 0)
    throw new DomainError("TOO_MANY_ATTEMPTS", "Demasiados intentos. Espera unos minutos y vuelve a probar.", 429);
}

const address = (email: string) => email.trim().toLowerCase();
const byVisitor = (request: Request, name: string, max: number, seconds: number): Limit[] => {
  const visitor = visitorOf(request);
  return visitor ? [{ key: `${name}:ip:${visitor}`, max, seconds }] : [];
};

export const limits = {
  /** Per account and place first, so nobody can lock another person out from elsewhere. */
  signin: (request: Request, email: string): Limit[] => [
    { key: `signin:${address(email)}:${visitorOf(request) ?? "?"}`, max: 12, seconds: 15 * MINUTE },
    { key: `signin:${address(email)}`, max: 100, seconds: HOUR },
    ...byVisitor(request, "signin", 80, 15 * MINUTE),
  ],
  /** Anything that sends an e-mail to an address someone typed. */
  mailTo: (request: Request, email: string): Limit[] => [
    { key: `mail:${address(email)}`, max: 8, seconds: HOUR },
    { key: `mail-day:${address(email)}`, max: 20, seconds: DAY },
    ...byVisitor(request, "mail", 15, HOUR),
  ],
  /** Six digits: a handful of tries, also with many requests at once. */
  code: (request: Request, email: string): Limit[] => [
    { key: `code:${address(email)}`, max: 10, seconds: 15 * MINUTE },
    { key: `code-day:${address(email)}`, max: 40, seconds: DAY },
    ...byVisitor(request, "code", 40, HOUR),
  ],
  /** Trial coupons: few tries per visitor and e-mail, and a ceiling for everyone, so nobody guesses codes. */
  coupon: (request: Request, email: string): Limit[] => [
    { key: `coupon:${address(email)}`, max: 6, seconds: HOUR },
    ...byVisitor(request, "coupon", 10, HOUR),
    { key: "coupon:all", max: 300, seconds: HOUR },
  ],
  invite: (request: Request): Limit[] => byVisitor(request, "invite", 60, 15 * MINUTE),
  /** Asking again for the password of a session that is already open. */
  password: (person: string): Limit[] => [{ key: `password:${person}`, max: 12, seconds: 15 * MINUTE }],
  /** Invitations: the same person, and how many a workspace sends. */
  teamMail: (org: string, email: string): Limit[] => [
    { key: `team:${org}`, max: 60, seconds: DAY },
    { key: `team-to:${address(email)}`, max: 6, seconds: DAY },
  ],
  /** Work a workspace asks the server to do outside (mail, downloads, files). */
  outside: (name: string, org: string, max: number, seconds = HOUR): Limit[] => [{ key: `${name}:${org}`, max, seconds }],
};
