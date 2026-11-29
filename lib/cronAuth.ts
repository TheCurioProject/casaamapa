import { createHash, timingSafeEqual } from "node:crypto";

const digest = (text: string) => createHash("sha256").update(text).digest();
/** Takes the same time whatever was sent. */
const same = (a: string | null, b: string) => timingSafeEqual(digest(a ?? ""), digest(b));

export function isCronAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  return same(request.headers.get("authorization"), `Bearer ${secret}`) || same(request.headers.get("x-cron-secret"), secret);
}
