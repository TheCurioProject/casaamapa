import { createHmac, randomInt } from "node:crypto";
import { createClient, type AuthError, type SupabaseClient, type User } from "@supabase/supabase-js";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { sendEmailChangeCode, sendEmailChanged } from "./account-mail";
import { supabasePublicConfig } from "./config";
import { serviceRpc } from "./service-rpc";
import { findUserByEmail } from "./users";

/** "Mi cuenta": what one person changes about themselves. */
type Admin = ReturnType<typeof supabaseAdminClient>;

export type AccountOverview = {
  pendingEmail: string | null;
  workspaces: {
    id: string;
    name: string;
    role: string;
    closes: boolean;
    members: number;
    properties: number;
    reservations: number;
    guests: number;
    customer: string | null;
    subscription: string | null;
    /** Mercado Pago subscriptions that can still charge. */
    agreements?: string[];
  }[];
};
export const accountOverview = (person: string) =>
  serviceRpc<AccountOverview>("pms_service_account_overview", { person });

/** What this person closed and can still take back (7 days). */
export type WorkspaceClosure = { name: string; eraseAt: string };
export const workspaceClosures = (person: string) =>
  serviceRpc<WorkspaceClosure[]>("pms_service_workspace_closure", { person }).catch(() => [] as WorkspaceClosure[]);

/** The account as Auth has it now (the session's copy can be an hour old). */
export async function accountOf(admin: Admin, id: string) {
  const { data, error } = await admin.auth.admin.getUserById(id);
  invariant(!error && data.user?.email, "ACCOUNT_UNAVAILABLE", "No pudimos leer tu cuenta. Inténtalo de nuevo.", 503);
  return data.user as User & { email: string };
}

/** First and last name; accounts created before they were separate have one text. */
export function namesOf(user: Pick<User, "user_metadata" | "email">) {
  const meta = user.user_metadata ?? {};
  const full = String(meta.name || user.email?.split("@")[0] || "").trim();
  if (typeof meta.first_name === "string" && meta.first_name.trim())
    return { firstName: meta.first_name.trim(), lastName: String(meta.last_name ?? "").trim() };
  const [first = "", ...rest] = full.split(/\s+/);
  return { firstName: first, lastName: rest.join(" ") };
}

/** Asks Auth whether the password is right, in a session of its own that is closed at once. */
export async function verifyPassword(email: string, password: string) {
  const { url, key } = supabasePublicConfig();
  const probe = createClient(url!, key!, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error } = await probe.auth.signInWithPassword({ email, password });
  if (!error) {
    await probe.auth.signOut({ scope: "local" }).catch(() => null);
    return;
  }
  if (error.status === 429)
    throw new DomainError("TOO_MANY_ATTEMPTS", "Demasiados intentos. Espera unos minutos y vuelve a probar.", 429);
  if (error.code === "invalid_credentials" || error.status === 400)
    throw new DomainError("WRONG_PASSWORD", "Tu contraseña actual no es correcta.", 400);
  throw new DomainError("ACCOUNT_UNAVAILABLE", "No pudimos comprobar tu contraseña. Inténtalo de nuevo.", 503);
}

const taken = () => new DomainError("EMAIL_TAKEN", "Ese correo ya tiene una cuenta en CALA.", 409);
export const isTaken = (error: AuthError) =>
  error.code === "email_exists" || /already|registered|exists/i.test(error.message);

/** An abandoned sign-up (never confirmed, no workspace) does not own the address. */
async function claimAddress(admin: Admin, user: User, email: string, release: boolean) {
  const other = await findUserByEmail(admin, email);
  if (!other) return;
  invariant(other.id !== user.id, "SAME_EMAIL", "Ese ya es el correo de tu cuenta.", 400);
  if (other.email_confirmed_at) throw taken();
  const { count, error } = await (admin as unknown as SupabaseClient)
    .from("organization_members")
    .select("user_id", { count: "exact", head: true })
    .eq("user_id", other.id);
  if (error || count) throw taken();
  if (release) await admin.auth.admin.deleteUser(other.id);
}

/** Only this is stored. The database keeps the address next to it. */
export function emailCodeHash(person: string, code: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  invariant(key, "SUPABASE_NOT_CONFIGURED", "Falta configurar Supabase.", 503);
  return createHmac("sha256", key).update(`cala-email-change:${person}:${code}`).digest("hex");
}

/** Step 1: a 6-digit code to the NEW address. Nothing changes yet. */
export async function startEmailChange(admin: Admin, user: User, address: string, locale: "es" | "en") {
  const email = address.trim().toLowerCase();
  invariant(email !== user.email?.toLowerCase(), "SAME_EMAIL", "Ese ya es el correo de tu cuenta.", 400);
  await claimAddress(admin, user, email, false);
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const result = await serviceRpc<string>("pms_service_email_change_start", {
    person: user.id,
    address: email,
    hash: emailCodeHash(user.id, code),
  });
  invariant(result !== "cooldown", "CODE_COOLDOWN", "Espera un minuto antes de pedir otro código.", 429);
  invariant(result !== "limit", "CODE_LIMIT", "Pediste demasiados códigos hoy. Inténtalo mañana.", 429);
  await sendEmailChangeCode(email, code, locale);
  return email;
}

const codeProblems: Record<string, [string, string, number]> = {
  missing: ["CODE_MISSING", "Solicita un código nuevo para cambiar tu correo.", 400],
  locked: ["CODE_LOCKED", "Demasiados intentos. Solicita un código nuevo.", 429],
  expired: ["CODE_EXPIRED", "El código caducó. Solicita uno nuevo.", 400],
  invalid: ["CODE_INVALID", "El código no es correcto. Revisa el correo e inténtalo de nuevo.", 400],
};

/** Step 2: the code proves the new address; the old one is told. */
export async function finishEmailChange(admin: Admin, user: User, code: string, locale: "es" | "en") {
  const checked = await serviceRpc<{ status: string; email?: string }>("pms_service_email_change_check", {
    person: user.id,
    hash: emailCodeHash(user.id, code),
  });
  if (checked.status !== "ok") {
    const [name, message, status] = codeProblems[checked.status] ?? codeProblems.missing;
    throw new DomainError(name, message, status);
  }
  const email = checked.email!;
  await claimAddress(admin, user, email, true);
  const { error } = await admin.auth.admin.updateUserById(user.id, { email, email_confirm: true });
  if (error) {
    if (isTaken(error)) throw taken();
    throw new DomainError("ACCOUNT_UNAVAILABLE", "No pudimos cambiar tu correo. Inténtalo de nuevo.", 503);
  }
  // The change is made: none of this may look like a failure.
  await serviceRpc<string[]>("pms_service_account_changed", {
    person: user.id,
    old_email: user.email,
    new_email: email,
  }).catch(() => []);
  await sendEmailChanged(user.email!, email, locale).catch((e) => console.error("[CALA account] mail:", String(e)));
  return email;
}

/** Closes every other session of the account (other phones and computers). */
export async function changePassword(
  admin: Admin,
  client: SupabaseClient,
  user: User & { email: string },
  password: string,
) {
  const { error } = await admin.auth.admin.updateUserById(user.id, { password });
  if (error) {
    const weak = error.code === "weak_password" || /weak|pwned|password/i.test(error.message);
    throw new DomainError(
      weak ? "WEAK_PASSWORD" : "ACCOUNT_UNAVAILABLE",
      weak
        ? "Esa contraseña es fácil de adivinar. Elige otra más larga o menos común."
        : "No pudimos cambiar tu contraseña. Inténtalo de nuevo.",
      weak ? 400 : 503,
    );
  }
  // Auth ends all sessions with the password: this browser gets a new one.
  const { error: signInError } = await client.auth.signInWithPassword({ email: user.email, password });
  if (signInError) return false;
  await client.auth.signOut({ scope: "others" }).catch(() => null);
  return true;
}
