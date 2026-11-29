import { cookies, headers } from "next/headers";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseServerClient } from "@/cala/infrastructure/supabase/server";
import { calaConfiguration } from "./config";
import { assertSamePerson, sessionToken } from "./session-cookie";
import { invariant } from "@/cala/domain/shared/errors";

/** Remembers which workspace the browser has open (only a hint: membership is always rechecked). */
export const ORGANIZATION_COOKIE = "cala-org";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the tab that asks says it shows (see src/cala/lib/tabs.ts). */
async function tabHeaders() {
  try {
    return new Headers(await headers());
  } catch {
    return new Headers(); // outside a request
  }
}

async function preferredOrganization(requested?: string | null) {
  if (requested) {
    invariant(UUID.test(requested), "FORBIDDEN", "Organización no permitida.", 403);
    return requested;
  }
  try {
    const value = (await cookies()).get(ORGANIZATION_COOKIE)?.value;
    return value && UUID.test(value) ? value : null;
  } catch {
    return null;
  }
}

type Context = {
  userId: string;
  email: string | null;
  metadata: Record<string, unknown>;
  organizationId: string;
  roleId: string;
  roleKey: string;
  allProperties: boolean;
  writable: boolean;
};

/**
 * Multi-tenant access check for every private request, in ONE database call.
 *
 * Postgres verifies the session token, that the session was not closed, and the
 * person's ACTIVE membership: an explicitly requested organization must be one
 * of them (otherwise 403); without one, the remembered workspace (cookie) or
 * the oldest membership is used. The tab names its own workspace (X-Cala-Org)
 * and person (X-Cala-User): the cookies are shared by every tab. Row-level security enforces the same boundary
 * again on every query.
 */
export async function requireCalaAccess(
  existingClient?: Awaited<ReturnType<typeof supabaseServerClient>>,
  requestedOrganizationId?: string | null,
) {
  invariant(
    calaConfiguration().ready,
    "SETUP_REQUIRED",
    "Completa la configuración de Supabase para abrir el panel.",
    503,
  );
  const client = existingClient ?? (await supabaseServerClient());
  const tab = await tabHeaders();
  assertSamePerson(tab, sessionToken(tab.get("cookie"), process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")?.user);
  const named = requestedOrganizationId ?? tab.get("X-Cala-Org");
  const wanted = await preferredOrganization(named);
  const ask = (org: string | null) =>
    (client as unknown as SupabaseClient).rpc("pms_context", { org });
  let { data, error } = await ask(wanted);
  // A remembered workspace the person left: open theirs instead.
  if (error?.message === "FORBIDDEN" && wanted && !named)
    ({ data, error } = await ask(null));
  invariant(
    error?.message !== "UNAUTHORIZED" && !/^PGRST30|jwt/i.test(`${error?.code ?? ""} ${error?.message ?? ""}`) && !/permission denied for function/i.test(error?.message ?? ""),
    "UNAUTHORIZED",
    "Inicia sesión para continuar.",
    401,
  );
  invariant(
    error?.code !== "42501",
    "FORBIDDEN",
    "Tu cuenta no tiene acceso a este espacio de CALA.",
    403,
  );
  invariant(!error && data, "ACCESS_UNAVAILABLE", "No se pudo verificar tu acceso.", 503);
  const context = data as Context;
  return {
    client,
    user: {
      id: context.userId,
      email: context.email ?? undefined,
      user_metadata: context.metadata,
    },
    member: {
      organization_id: context.organizationId,
      user_id: context.userId,
      role_id: context.roleId,
      role_key: context.roleKey,
      all_properties: context.allProperties,
    },
    organizationId: context.organizationId,
    writable: context.writable,
  };
}

/** Writes outside pms_command (documents, invitations…) on a lapsed workspace. */
export function assertWritable(access: { writable: boolean }) {
  invariant(
    access.writable,
    "SUBSCRIPTION_INACTIVE",
    "Tu espacio está en modo solo lectura porque la suscripción no está activa. Actívala en Configuración → Suscripción.",
    402,
  );
}
