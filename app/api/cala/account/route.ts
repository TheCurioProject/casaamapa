import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { body, failure } from "@/cala/infrastructure/http/server";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { assertOrigin } from "@/cala/lib/runtime";
import { ORGANIZATION_COOKIE } from "@/lib/cala/access";
import { requireCalaAccess } from "@/lib/cala/access";
import {
  accountOf,
  accountOverview,
  changePassword,
  finishEmailChange,
  namesOf,
  startEmailChange,
  verifyPassword,
} from "@/lib/cala/account";
import { sendAccountDeleted, sendPasswordChanged } from "@/lib/cala/account-mail";
import { runAccountPurges } from "@/lib/cala/account-purge";
import { CANCEL_REASONS } from "@/lib/cala/cancellation";
import { requestLocale } from "@/lib/cala/request-locale";
import { serviceRpc } from "@/lib/cala/service-rpc";
import { assertPassword, newPassword } from "@/lib/cala/password";
import { limits, throttle } from "@/lib/cala/throttle";
export const dynamic = "force-dynamic";

/** Single installation: there is no CALA team panel, only members of Casa Amapa. */
async function requirePerson() {
  const { client, user } = await requireCalaAccess();
  return { client, user, staff: false };
}

/** A person's own account (customers and CALA's team). Also works in read-only mode. */
export async function GET() {
  try {
    const { user, staff } = await requirePerson();
    const [account, overview] = await Promise.all([
      accountOf(supabaseAdminClient(), user.id),
      accountOverview(user.id),
    ]);
    return NextResponse.json({
      email: account.email,
      ...namesOf(account),
      pendingEmail: overview.pendingEmail,
      staff,
      workspaces: overview.workspaces.map(({ customer, subscription, agreements, ...w }) => {
        void customer;
        void subscription;
        void agreements;
        return { ...w, billed: false };
      }),
    });
  } catch (error) {
    return failure(error);
  }
}

const name = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((v) => v.replace(/[\p{Cc}\p{Cf}<>]/gu, " ").replace(/\s+/g, " ").trim())
    .pipe(z.string().max(max));
const password = z.string().min(1).max(256);

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("profile"), firstName: name(60).pipe(z.string().min(1)), lastName: name(80) }),
  z.object({ action: z.literal("password"), current: password, password: newPassword }),
  z.object({ action: z.literal("email_start"), email: z.email().max(255), current: password }),
  z.object({ action: z.literal("email_finish"), code: z.string().regex(/^\d{6}$/) }),
  z.object({ action: z.literal("email_cancel") }),
  z.object({
    action: z.literal("delete"),
    current: password,
    /** The workspaces the person saw would close. */
    closing: z.array(z.uuid()).max(50),
    reason: z.enum(CANCEL_REASONS),
    comment: z.string().max(1000).default(""),
  }),
]);

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const data = input.parse(await body(request));
    const { client: typed, user } = await requirePerson();
    const client = typed as unknown as SupabaseClient;
    const admin = supabaseAdminClient();
    const locale = requestLocale(request);

    if (data.action === "profile") {
      const { error } = await client.auth.updateUser({
        data: {
          name: `${data.firstName} ${data.lastName}`.trim(),
          first_name: data.firstName,
          last_name: data.lastName,
        },
      });
      invariant(!error, "ACCOUNT_UNAVAILABLE", "No pudimos guardar tu nombre. Inténtalo de nuevo.", 503);
      // The panel reads it from the session token: renew it now.
      await client.auth.refreshSession().catch(() => null);
      await serviceRpc("pms_service_account_changed", { person: user.id }).catch(() => null);
      return NextResponse.json({ ok: true, firstName: data.firstName, lastName: data.lastName });
    }

    if (data.action === "email_cancel") {
      await serviceRpc("pms_service_email_change_cancel", { person: user.id });
      return NextResponse.json({ ok: true });
    }

    const account = await accountOf(admin, user.id);
    // Everything that asks for the password again.
    if (data.action !== "email_finish") await throttle(limits.password(user.id));

    if (data.action === "email_start") {
      await verifyPassword(account.email, data.current);
      return NextResponse.json({ ok: true, pendingEmail: await startEmailChange(admin, account, data.email, locale) });
    }

    if (data.action === "email_finish") {
      const email = await finishEmailChange(admin, account, data.code, locale);
      await client.auth.refreshSession().catch(() => null);
      return NextResponse.json({ ok: true, email });
    }

    if (data.action === "password") {
      await verifyPassword(account.email, data.current);
      invariant(
        data.current !== data.password,
        "SAME_PASSWORD",
        "La nueva contraseña debe ser distinta de la actual.",
        400,
      );
      assertPassword(data.password, account.email);
      const signedIn = await changePassword(admin, client, account, data.password);
      await sendPasswordChanged(account.email, locale).catch(() => null);
      return NextResponse.json({ ok: true, signedIn });
    }

    // delete
    await verifyPassword(account.email, data.current);
    const closing = (await accountOverview(user.id)).workspaces.filter((w) => w.closes);
    const changed = () =>
      new DomainError(
        "ACCOUNT_CHANGED",
        "Tus espacios cambiaron desde que abriste esta pantalla. Revísalos y vuelve a intentarlo.",
        409,
      );
    if (closing.map((w) => w.id).sort().join() !== [...new Set(data.closing)].sort().join()) throw changed();
    // Single installation: deleting the owner would erase all of Casa Amapa.
    invariant(
      !closing.length,
      "OWNER_ACCOUNT",
      "Eres el dueño del espacio de Casa Amapa: tu cuenta no se puede eliminar desde aquí.",
      409,
    );
    const done = await serviceRpc<{ closed: number; eraseAt: string | null }>("pms_service_account_delete", {
      person: user.id,
      closing: closing.map((w) => w.id),
      why: data.reason,
      detail: data.comment,
    }, 55000).catch(
      (error: Error) => {
        if (/ACCOUNT_CHANGED/.test(error.message)) throw changed();
        if (/STAFF_ACCOUNT/.test(error.message))
          throw new DomainError("STAFF_ACCOUNT", "Eres parte del equipo de CALA: primero deja el equipo.", 409);
        console.error("[CALA account] delete failed:", error.message);
        throw new DomainError("ACCOUNT_UNAVAILABLE", "No pudimos eliminar tu cuenta. Inténtalo de nuevo.", 503);
      },
    );
    // Nobody enters from here on. Their workspace is erased by the cron when its 7 days are over.
    await client.auth.signOut().catch(() => null);
    await runAccountPurges().catch((e) => console.error("[CALA account] purge:", String(e)));
    await sendAccountDeleted(account.email, locale, done?.eraseAt ?? null).catch(() => null);
    const response = NextResponse.json({ ok: true });
    response.cookies.set(ORGANIZATION_COOKIE, "", { path: "/", maxAge: 0 });
    return response;
  } catch (error) {
    return failure(error);
  }
}
