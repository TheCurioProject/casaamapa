import { z } from "zod";
import { commandSchema } from "@/cala/application/schemas";
import { commandFailure, commandResult } from "@/cala/infrastructure/supabase/commands";
import { body, failure } from "@/cala/infrastructure/http/server";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { assertOrigin } from "@/cala/lib/runtime";
import { assertSamePerson, cookieMap, readToken, sessionToken } from "./session-cookie";
import { deliverPushQuietly, pushConfigured, pushPublicKey } from "./push";

/**
 * The requests every open panel repeats, answered without loading Next.js:
 *
 *   POST /api/cala/sync/           what changed since the cursor
 *   GET  /api/cala/sync/?entity=   activity of one stay
 *   POST /api/cala/commands/       save + the changes it caused
 *   GET  /api/cala/notifications/  the bell
 *
 * On Cloudflare, cloudflare-worker.mjs calls this before Next (a few
 * milliseconds of CPU, 1–2 requests to Supabase). Everywhere else the Next
 * routes call the same function, so there is one implementation.
 *
 * Security: the user's own token goes to Postgres, which verifies it and
 * applies membership, permissions and property scope. Nothing here uses the
 * service role.
 */
type Env = Record<string, string | undefined>;
type Background = (work: Promise<unknown>) => void;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const syncInput = z.object({
  organizationId: z.string().regex(UUID).nullish(),
  cursor: z.string().max(2000).nullish(),
  fingerprint: z.string().max(64).nullish(),
});
/** Seconds left below which the session is renewed first. */
export const RENEW_BEFORE = 20;
const noStore = { "Cache-Control": "private, no-store" };

function database(env: Env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  invariant(url && key && env.DATA_BACKEND === "supabase", "SETUP_REQUIRED", "Completa la configuración de Supabase para abrir el panel.", 503);
  return { url: url!.replace(/\/+$/, ""), key: key! };
}

async function rpc(db: { url: string; key: string }, token: string, name: string, args: unknown) {
  const response = await fetch(`${db.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: db.key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(20000),
  }).catch(() => null);
  if (!response) throw new DomainError("ACCESS_UNAVAILABLE", "No pudimos conectar con la base de datos. Inténtalo de nuevo.", 503);
  return response;
}

/** PostgREST error → what the panel understands. */
async function refusal(response: Response) {
  const error = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
  if (response.status === 401 || error.message === "UNAUTHORIZED" || /^PGRST30/.test(error.code ?? ""))
    return new DomainError("UNAUTHORIZED", "Inicia sesión para continuar.", 401);
  if (error.code === "42501") return new DomainError("FORBIDDEN", "Tu cuenta no tiene acceso a este espacio de CALA.", 403);
  return new DomainError("WORKSPACE_READ_FAILED", "No pudimos cargar tu espacio. Inténtalo de nuevo.", 503);
}

async function sync(request: Request, db: ReturnType<typeof database>, token: string) {
  if (request.method === "GET") {
    const query = new URL(request.url).searchParams;
    const org = query.get("organizationId") ?? "";
    const entity = query.get("entity") ?? "";
    invariant(UUID.test(org) && UUID.test(entity), "VALIDATION", "Solicitud inválida.", 400);
    const response = await rpc(db, token, "pms_entity_audits", { org, entity });
    if (!response.ok) throw await refusal(response);
    return new Response(response.body, { headers: { "Content-Type": "application/json", ...noStore } });
  }
  assertOrigin(request);
  const input = syncInput.parse(await body(request));
  const response = await rpc(db, token, "pms_sync", {
    org: input.organizationId ?? null,
    cursor: input.cursor ?? null,
    fingerprint: input.fingerprint ?? null,
  });
  if (!response.ok) throw await refusal(response);
  // Streamed through untouched: the browser builds the view.
  return new Response(response.body, { headers: { "Content-Type": "application/json", ...noStore } });
}

async function command(request: Request, db: ReturnType<typeof database>, token: string, background: Background) {
  assertOrigin(request);
  const input = commandSchema.parse(await body(request));
  invariant(
    "organizationId" in input && UUID.test(String(input.organizationId)),
    "FORBIDDEN",
    "Operación fuera de este alojamiento.",
    403,
  );
  const response = await rpc(db, token, "pms_command", {
    command: input,
    idempotency_key: request.headers.get("Idempotency-Key") || "",
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
    if (response.status === 401 || error.message === "UNAUTHORIZED")
      throw new DomainError("UNAUTHORIZED", "Inicia sesión para continuar.", 401);
    throw commandFailure({ code: error.code ?? "", message: error.message ?? "" });
  }
  const result = commandResult(await response.json());
  // New stays, finished tasks… reach phones right away.
  background(deliverPushQuietly());
  const cursor = request.headers.get("X-Cala-Cursor");
  if (cursor && cursor.length <= 2000) {
    const changes = await rpc(db, token, "pms_sync", {
      org: input.organizationId,
      cursor,
      fingerprint: request.headers.get("X-Cala-Fingerprint") ?? null,
    }).catch(() => null);
    // The command is already saved: without changes the panel reads them later.
    if (changes?.ok)
      return new Response(`${JSON.stringify(result).slice(0, -1)},"sync":${await changes.text()}}`, {
        headers: { "Content-Type": "application/json", ...noStore },
      });
  }
  return Response.json(result, { headers: noStore });
}

async function bell(request: Request, db: ReturnType<typeof database>, token: string) {
  // The workspace of the tab that asks; the cookie belongs to all of them.
  const organizationId = request.headers.get("X-Cala-Org") ?? cookieMap(request.headers.get("cookie")).get("cala-org") ?? "";
  if (!UUID.test(organizationId)) return null;
  const response = await rpc(db, token, "pms_notifications", { command: { action: "list", organizationId } });
  if (!response.ok) throw await refusal(response);
  const list = await response.text();
  const push = JSON.stringify({ configured: pushConfigured(), publicKey: pushPublicKey() });
  return new Response(`${list.trimEnd().slice(0, -1)},"push":${push}}`, {
    headers: { "Content-Type": "application/json", ...noStore },
  });
}

/**
 * null = not for this lane (another address, or a session that must be renewed
 * first: only a Next route can write the new cookies). `renewed` is the token a
 * Next route got after renewing; with it the lane never defers.
 */
export async function fastLane(
  request: Request,
  env: Env,
  background: Background = (work) => void work,
  renewed?: { token: string } | null,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  const kind =
    path === "/api/cala/sync/" && (request.method === "POST" || request.method === "GET")
      ? "sync"
      : path === "/api/cala/commands/" && request.method === "POST"
        ? "command"
        : path === "/api/cala/notifications/" && request.method === "GET"
          ? "bell"
          : null;
  if (!kind) return null;
  try {
    const db = database(env);
    const session = sessionToken(request.headers.get("cookie"), db.url);
    if (renewed === undefined && session && session.expiresAt < Date.now() / 1000 + RENEW_BEFORE) return null;
    const current = renewed === undefined ? session : renewed && readToken(renewed.token);
    invariant(current, "UNAUTHORIZED", "Inicia sesión para continuar.", 401);
    const { token, expiresAt, user } = current!;
    assertSamePerson(request.headers, user);
    const response =
      kind === "sync"
        ? await sync(request, db, token)
        : kind === "command"
          ? await command(request, db, token, background)
          : await bell(request, db, token);
    // Seconds left, so the browser's tabs agree on who renews it.
    response?.headers.set("X-Cala-Session", String(Math.max(0, Math.floor(expiresAt - Date.now() / 1000))));
    return response;
  } catch (error) {
    return failure(error);
  }
}
