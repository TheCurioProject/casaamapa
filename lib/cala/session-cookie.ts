import { DomainError } from "@/cala/domain/shared/errors";

/**
 * Reads the Supabase access token from the session cookies without loading the
 * Supabase client. It is NOT verified here: Postgres (PostgREST) verifies the
 * signature on every call that uses it.
 */
export interface SessionToken {
  token: string;
  /** Seconds since epoch. */
  expiresAt: number;
  /** Whose it is. */
  user: string | null;
}

function decode(value: string) {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function cookieMap(header: string | null) {
  const map = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) map.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return map;
}

export function sessionToken(header: string | null, supabaseUrl: string): SessionToken | null {
  try {
    const name = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
    const cookies = cookieMap(header);
    let raw = cookies.get(name);
    if (raw === undefined) {
      // Long sessions are split: name.0, name.1…
      const chunks: string[] = [];
      for (let i = 0; cookies.has(`${name}.${i}`); i++) chunks.push(cookies.get(`${name}.${i}`)!);
      raw = chunks.join("");
    }
    if (!raw) return null;
    raw = decodeURIComponent(raw);
    const json = JSON.parse(raw.startsWith("base64-") ? decode(raw.slice(7)) : raw) as { access_token?: string };
    const token = json.access_token;
    if (!token) return null;
    return readToken(token);
  } catch {
    return null;
  }
}
export function readToken(token: string): SessionToken | null {
  try {
    const claims = JSON.parse(decode(token.split(".")[1])) as { exp?: number; sub?: string };
    return typeof claims.exp === "number" ? { token, expiresAt: claims.exp, user: claims.sub ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * Every tab of a browser shares its cookies. A tab that still shows one person
 * after another signed in must not read or change anything with the new session.
 */
export function assertSamePerson(headers: Headers, user: string | null | undefined) {
  const shown = headers.get("X-Cala-User");
  if (shown && user && shown !== user)
    throw new DomainError("SESSION_CHANGED", "Otra cuenta inició sesión en este navegador. Recarga para continuar.", 409);
}
