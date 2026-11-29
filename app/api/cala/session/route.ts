import { NextResponse } from "next/server";
import { z } from "zod";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { requireCalaAccess } from "@/lib/cala/access";
import { supabaseServerClient } from "@/cala/infrastructure/supabase/server";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { SupabaseAuthAdapter } from "@/cala/infrastructure/supabase/auth";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { acceptInvite, checkInvite } from "@/lib/cala/team-invitation";
import { sendPasswordReset } from "@/lib/cala/account-mail";
import { siteUrl } from "@/lib/cala/config";
import { assertPassword, newPassword } from "@/lib/cala/password";
import { limits, throttle } from "@/lib/cala/throttle";

export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const { user } = await requireCalaAccess();
    return NextResponse.json({
      authenticated: true,
      hasOrganization: true,
      assistantCompleted: true,
      user: {
        id: user.id,
        email: user.email,
        name: String(
          user.user_metadata.name || user.email?.split("@")[0] || "Anfitrión",
        ),
      },
    });
  } catch (error) {
    if (error instanceof DomainError && error.status === 401)
      return NextResponse.json({ authenticated: false });
    return failure(error);
  }
}
export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const input = z
      .discriminatedUnion("action", [
        z.object({ action: z.literal("logout") }),
        z.object({ action: z.literal("assistant_complete") }),
        z.object({ action: z.literal("stepup") }),
        z.object({
          action: z.literal("signin"),
          email: z.email().max(255),
          password: z.string().min(1).max(256),
        }),
        z.object({
          action: z.literal("password_reset"),
          email: z.email().max(255),
        }),
        z.object({
          action: z.literal("invite_info"),
          invite: z.string().min(1).max(200),
        }),
        z.object({
          action: z.literal("invite_accept"),
          invite: z.string().min(1).max(200),
          password: newPassword,
        }),
      ])
      .parse(await body(request));
    const client = await supabaseServerClient();
    if (input.action === "logout") {
      const { error } = await client.auth.signOut();
      invariant(!error, "SIGN_OUT_FAILED", "No se pudo cerrar sesión.", 503);
      return NextResponse.json({ authenticated: false });
    }
    if (input.action === "assistant_complete") {
      await requireCalaAccess(client);
      const { error } = await client.auth.updateUser({
        data: { cala_assistant_completed: true },
      });
      invariant(
        !error,
        "PROFILE_UPDATE_FAILED",
        "No se pudo guardar tu avance.",
        503,
      );
      // The panel reads it from the session token: renew it now.
      await client.auth.refreshSession().catch(() => null);
      return NextResponse.json({
        authenticated: true,
        assistantCompleted: true,
      });
    }
    if (input.action === "stepup") {
      await requireCalaAccess(client);
      await new SupabaseAuthAdapter(client).requireMfa();
      return NextResponse.json({ authenticated: true });
    }
    if (input.action === "password_reset") {
      await throttle(limits.mailTo(request, input.email));
      await sendPasswordReset(input.email.toLowerCase(), `${siteUrl(request)}/cala/`);
      return NextResponse.json({ authenticated: false, reset: "sent" });
    }
    if (input.action === "invite_info") {
      await throttle(limits.invite(request));
      // Shown on the "choose your password" screen of an invitation link.
      const user = await checkInvite(supabaseAdminClient(), input.invite);
      return NextResponse.json({
        authenticated: false,
        invite: {
          email: user.email,
          name: String(user.user_metadata?.name || ""),
        },
      });
    }

    if (input.action === "invite_accept") {
      // Account activation: the emailed link proves the address and the
      // person chooses their own password. They sign in afterwards with it.
      await throttle(limits.invite(request));
      const admin = supabaseAdminClient();
      const user = await checkInvite(admin, input.invite);
      assertPassword(input.password, user.email);
      await acceptInvite(admin, user, input.password);
      return NextResponse.json({ authenticated: false, activated: true });
    }

    // signin
    await throttle(limits.signin(request, input.email));
    const { error } = await client.auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });
    invariant(
      !error,
      "SIGN_IN_FAILED",
      "No se pudo iniciar sesión. Revisa tu correo y contraseña.",
      401,
    );
    try {
      await requireCalaAccess(client);
    } catch (accessError) {
      // Only members of Casa Amapa enter this panel.
      await client.auth.signOut();
      throw accessError;
    }
    return NextResponse.json({ authenticated: true });
  } catch (error) {
    return failure(error);
  }
}
