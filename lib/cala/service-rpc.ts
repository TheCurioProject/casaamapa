import { DomainError, invariant } from "@/cala/domain/shared/errors";

/**
 * Service-role RPC over plain fetch, for scheduled jobs and webhooks only. The
 * key never leaves the server.
 */
export async function serviceRpc<T = unknown>(name: string, args: Record<string, unknown> = {}, timeout = 25000): Promise<T> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  invariant(url && key, "SUPABASE_NOT_CONFIGURED", "Falta configurar SUPABASE_SERVICE_ROLE_KEY en las variables de entorno.", 503);
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: key!, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  if (!response.ok) {
    const message = (() => {
      try {
        return (JSON.parse(text) as { message?: string }).message;
      } catch {
        return "";
      }
    })();
    throw new DomainError("SERVICE_FAILED", `${name}: ${message || response.status}`, 503);
  }
  return (text ? JSON.parse(text) : null) as T;
}
