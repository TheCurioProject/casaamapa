import type { SupabaseClient } from "@supabase/supabase-js";
import { resend } from "@/lib/resend";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { invariant } from "@/cala/domain/shared/errors";
import { SUPPORT_EMAIL, formatMxn } from "./plans";

/**
 * Account e-mails sent through Resend (not Supabase's built-in mailer, whose
 * free quota is a few messages per hour).
 */
function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

function layout(
  title: string,
  body: string,
  action: { label: string; href: string } | { code: string } | null,
  footer: string,
) {
  const block = !action
    ? ""
    : "code" in action
      ? `<p style="margin:24px 0 0;font-size:34px;font-weight:700;letter-spacing:.32em;text-align:center;color:#1f5f5b;font-family:Menlo,Consolas,monospace">${escapeHtml(action.code)}</p>`
      : `<a href="${escapeHtml(action.href)}" style="display:inline-block;margin-top:24px;background:#2f7773;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:999px">${escapeHtml(action.label)}</a>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#F5F2EA;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#102A2A">
<div style="max-width:520px;margin:0 auto;padding:40px 20px">
<p style="margin:0 0 24px;font-size:12px;letter-spacing:.18em;color:#69645b">CALA</p>
<div style="background:#fffdf8;border:1px solid #e6dfd2;border-radius:18px;padding:32px 24px">
<h1 style="margin:0 0 12px;font-size:22px;font-weight:600">${escapeHtml(title)}</h1>
<p style="margin:0;font-size:15px;line-height:1.55;color:#4d4740;white-space:pre-line">${escapeHtml(body)}</p>
${block}
</div>
<p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#8a8178">${escapeHtml(footer)}</p>
</div></body></html>`;
}

/** Same outcome whether or not the account exists (no e-mail probing). */
export async function sendPasswordReset(email: string, redirectTo: string) {
  const admin = supabaseAdminClient();
  const { data, error } = await admin.auth.admin.generateLink({
    type: "recovery",
    email,
    options: { redirectTo },
  });
  if (error || !data?.properties?.action_link) return;
  const link = data.properties.action_link;
  if (!process.env.RESEND_API_KEY) {
    if (process.env.NODE_ENV !== "production")
      console.info(`[CALA] Enlace para restablecer contraseña de ${email}: ${link}`);
    return;
  }
  const { error: sendError } = await resend.emails.send({
    from: process.env.CALA_EMAIL_FROM || "CALA <onboarding@resend.dev>",
    to: [email],
    replyTo: SUPPORT_EMAIL,
    subject: "Restablece tu contraseña de CALA",
    text: `Recibimos una solicitud para restablecer tu contraseña.\n\n${link}\n\nEl enlace caduca en 1 hora. Si no fuiste tú, ignora este correo.`,
    html: layout(
      "Restablece tu contraseña",
      "Recibimos una solicitud para cambiar la contraseña de tu cuenta CALA. El enlace caduca en 1 hora.",
      { label: "Elegir nueva contraseña", href: link },
      "Si no fuiste tú, ignora este correo: tu contraseña no cambiará.",
    ),
  });
  if (sendError) console.error("[CALA] Resend error (reset):", sendError.message);
}

/** Promised in the Terms: the owner hears about a failed charge and the 7 days. */
export async function sendPaymentFailed(organizationId: string, site: string, first = false) {
  if (!process.env.RESEND_API_KEY) return;
  const { data } = await (supabaseAdminClient() as unknown as SupabaseClient)
    .from("organization_subscriptions")
    .select("billing_email")
    .eq("organization_id", organizationId)
    .maybeSingle();
  const to = (data as { billing_email?: string | null } | null)?.billing_email;
  if (!to) return;
  const link = `${site}/admin/suscripcion/`;
  // The first charge activates the plan: there are no 7 days yet.
  const advice = first
    ? "Elige otra tarjeta o forma de pago para activar tu plan."
    : "Volveremos a intentarlo, pero te recomendamos actualizar tu forma de pago antes de 7 días para que tu espacio no pase a solo lectura.";
  const { error } = await resend.emails.send({
    from: process.env.CALA_EMAIL_FROM || "CALA <onboarding@resend.dev>",
    to: [to],
    replyTo: SUPPORT_EMAIL,
    subject: "No pudimos cobrar tu suscripción de CALA",
    text: `No pudimos cobrar tu suscripción de CALA. ${advice}\n\n${link}\n\nTus datos están a salvo.`,
    html: layout(
      "No pudimos cobrar tu suscripción",
      `Tu banco rechazó el cargo. ${advice} Tus datos están a salvo.`,
      { label: "Actualizar mi forma de pago", href: link },
      `¿Necesitas ayuda? Escríbenos a ${SUPPORT_EMAIL}.`,
    ),
  });
  if (error) console.error("[CALA] Resend error (payment):", error.message);
}

/** Promised in the Terms: at least 5 days before each charge (Stripe sends its own). */
export async function sendRenewalNotice(to: string, plan: string, amountMinor: number, at: Date, site: string) {
  invariant(process.env.RESEND_API_KEY, "EMAIL_NOT_CONFIGURED", "El envío de correos no está disponible por ahora.", 503);
  const link = `${site}/admin/suscripcion/`;
  const day = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" }).format(at);
  const amount = `${formatMxn(amountMinor / 100)} MXN, IVA incluido`;
  const { error } = await resend.emails.send({
    from: process.env.CALA_EMAIL_FROM || "CALA <onboarding@resend.dev>",
    to: [to],
    replyTo: SUPPORT_EMAIL,
    subject: `Tu plan ${plan} de CALA se cobra el ${day}`,
    text: `El ${day} se cobrará tu plan ${plan}: ${amount}, con Mercado Pago. Si quieres seguir, no tienes que hacer nada. Si no, cancela antes de esa fecha, sin penalización:\n\n${link}`,
    html: layout(
      `Tu plan ${plan} se cobra el ${day}`,
      `Se cobrarán ${amount}, con Mercado Pago. Si quieres seguir, no tienes que hacer nada. Si no, puedes cancelar antes de esa fecha, sin penalización, desde tu suscripción.`,
      { label: "Ver mi suscripción", href: link },
      `¿Necesitas ayuda? Escríbenos a ${SUPPORT_EMAIL}.`,
    ),
  });
  if (error) throw new Error(error.message);
}

type Locale = "es" | "en";
type Copy = { subject: string; title: string; body: string; footer: string };

async function deliver(to: string, copy: Copy, code?: string) {
  return resend.emails.send({
    from: process.env.CALA_EMAIL_FROM || "CALA <onboarding@resend.dev>",
    to: [to],
    replyTo: SUPPORT_EMAIL,
    subject: copy.subject,
    text: [copy.title, code, copy.body, copy.footer].filter(Boolean).join("\n\n"),
    html: layout(copy.title, copy.body, code ? { code } : null, copy.footer),
  });
}

/** Goes to the NEW address; without it there is no change, so a failure is told. */
export async function sendEmailChangeCode(to: string, code: string, locale: Locale) {
  if (!process.env.RESEND_API_KEY) {
    invariant(
      process.env.NODE_ENV !== "production",
      "EMAIL_NOT_CONFIGURED",
      "No se pudo enviar el código. Contacta al administrador.",
      503,
    );
    console.info(`[CALA account] Código para ${to}: ${code}`);
    return;
  }
  const { error } = await deliver(
    to,
    locale === "en"
      ? {
          subject: `${code} is your code to change your CALA email`,
          title: "Confirm your new email",
          body: "Enter this code in CALA → My account to use this address from now on. It expires in 10 minutes.",
          footer: "If you didn't ask for this change, ignore this email: nothing will change.",
        }
      : {
          subject: `${code} es tu código para cambiar tu correo de CALA`,
          title: "Confirma tu nuevo correo",
          body: "Escribe este código en CALA → Mi cuenta para usar esta dirección desde ahora. Caduca en 10 minutos.",
          footer: "Si no pediste este cambio, ignora este correo: nada cambiará.",
        },
    code,
  );
  if (error) console.error("[CALA account] Resend error:", error.message);
  invariant(!error, "EMAIL_FAILED", "No se pudo enviar el código. Intenta de nuevo en unos minutos.", 503);
}

/** A notice that can wait or fail: it never undoes what was already done. */
async function notice(to: string, copy: Copy) {
  if (!process.env.RESEND_API_KEY) return;
  const { error } = await deliver(to, copy);
  if (error) console.error("[CALA account] Resend error:", error.message);
}

/** To the OLD address: whoever lost the account finds out there. */
export const sendEmailChanged = (to: string, next: string, locale: Locale) =>
  notice(
    to,
    locale === "en"
      ? {
          subject: "Your CALA email was changed",
          title: "Your email was changed",
          body: `From now on you sign in to CALA with ${next}. This address no longer opens your account.`,
          footer: `If it wasn't you, write to ${SUPPORT_EMAIL} right away.`,
        }
      : {
          subject: "Tu correo de CALA cambió",
          title: "Tu correo cambió",
          body: `Desde ahora entras a CALA con ${next}. Esta dirección ya no abre tu cuenta.`,
          footer: `Si no fuiste tú, escríbenos de inmediato a ${SUPPORT_EMAIL}.`,
        },
  );

export const sendPasswordChanged = (to: string, locale: Locale) =>
  notice(
    to,
    locale === "en"
      ? {
          subject: "Your CALA password was changed",
          title: "Your password was changed",
          body: "We closed your session on your other devices. Sign in there with your new password.",
          footer: `If it wasn't you, choose a new password from the sign-in screen and write to ${SUPPORT_EMAIL}.`,
        }
      : {
          subject: "Tu contraseña de CALA cambió",
          title: "Tu contraseña cambió",
          body: "Cerramos tu sesión en tus otros dispositivos. Entra en ellos con tu nueva contraseña.",
          footer: `Si no fuiste tú, elige una contraseña nueva desde la pantalla de acceso y escríbenos a ${SUPPORT_EMAIL}.`,
        },
  );

const dayOf = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Mexico_City" }).format(new Date(iso));

/** `eraseAt`: they closed a workspace and can still take it back. */
export const sendAccountDeleted = (to: string, locale: Locale, eraseAt: string | null) =>
  notice(
    to,
    eraseAt
      ? locale === "en"
        ? {
            subject: "Your CALA account was closed",
            title: "Your account was closed",
            body: `Nobody can open your workspace any more, and we cancelled its subscription if it had one: there will be no further charges.\n\nIts data will be permanently deleted on ${dayOf(eraseAt, locale)}. If you change your mind, sign in to CALA before then with your email and password and choose “Recover my workspace”.`,
            footer: `If it wasn't you, recover it the same way, change your password and write to ${SUPPORT_EMAIL} right away.`,
          }
        : {
            subject: "Tu cuenta de CALA se cerró",
            title: "Tu cuenta se cerró",
            body: `Nadie puede abrir ya tu espacio y cancelamos su suscripción si la tenía: no habrá más cobros.\n\nSus datos se borrarán definitivamente el ${dayOf(eraseAt, locale)}. Si cambias de opinión, entra a CALA antes de esa fecha con tu correo y contraseña y elige «Recuperar mi espacio».`,
            footer: `Si no fuiste tú, recupéralo de la misma forma, cambia tu contraseña y escríbenos de inmediato a ${SUPPORT_EMAIL}.`,
          }
      : locale === "en"
      ? {
          subject: "Your CALA account was deleted",
          title: "Your account was deleted",
          body: "We deleted your account and its data, and cancelled its subscription if it had one. There will be no further charges. Thank you for the time you spent with us.",
          footer: `If it wasn't you, write to ${SUPPORT_EMAIL}. Deleted data cannot be recovered.`,
        }
      : {
          subject: "Tu cuenta de CALA se eliminó",
          title: "Tu cuenta se eliminó",
          body: "Eliminamos tu cuenta y sus datos, y cancelamos su suscripción si la tenía. No habrá más cobros. Gracias por el tiempo que pasaste con nosotros.",
          footer: `Si no fuiste tú, escríbenos a ${SUPPORT_EMAIL}. Los datos eliminados no se pueden recuperar.`,
        },
  );

export const sendWorkspaceRestored = (to: string, locale: Locale) =>
  notice(
    to,
    locale === "en"
      ? {
          subject: "Your CALA workspace is back",
          title: "Your workspace is back",
          body: "You recovered your workspace with all its data. If you were paying, choose a plan again in Settings → Subscription to keep saving changes.",
          footer: `If it wasn't you, change your password and write to ${SUPPORT_EMAIL}.`,
        }
      : {
          subject: "Recuperaste tu espacio de CALA",
          title: "Tu espacio está de vuelta",
          body: "Recuperaste tu espacio con todos sus datos. Si pagabas una suscripción, elige de nuevo tu plan en Configuración → Suscripción para seguir guardando cambios.",
          footer: `Si no fuiste tú, cambia tu contraseña y escríbenos a ${SUPPORT_EMAIL}.`,
        },
  );

/** To CALA's own mailbox. Never undoes nor delays what a customer did. */
export async function alertTeam(subject: string, intro: string, detail: string, link: string) {
  if (!process.env.RESEND_API_KEY) return;
  const { error } = await resend.emails
    .send({
      from: process.env.CALA_EMAIL_FROM || "CALA <onboarding@resend.dev>",
      to: [SUPPORT_EMAIL],
      subject: subject.slice(0, 180),
      text: [intro, detail, link].filter(Boolean).join("\n\n"),
      html: layout(subject, [intro, detail].filter(Boolean).join(" "), { label: "Abrir en el panel de CALA", href: link }, "Aviso interno del equipo de CALA."),
    })
    .catch((e: Error) => ({ error: { message: e.message } }));
  if (error) console.error("[CALA alert] Resend error:", error.message);
}

/** The answer also waits in their panel (Soporte). */
export async function sendSupportReply(to: string, number: number, subject: string, answer: string, site: string) {
  if (!process.env.RESEND_API_KEY) return false;
  const link = `${site}/admin/soporte/`;
  const { error } = await resend.emails.send({
    from: process.env.CALA_EMAIL_FROM || "CALA <onboarding@resend.dev>",
    to: [to],
    replyTo: SUPPORT_EMAIL,
    subject: `Soporte CALA respondió: ${subject}`.slice(0, 180),
    text: `${answer}\n\nSigue la conversación en ${link}\n\nSoporte CALA · conversación #${number}`,
    html: layout(`Re: ${subject}`, answer, { label: "Ver la conversación", href: link }, `Soporte CALA · conversación #${number}`),
  });
  if (error) console.error("[CALA support] Resend error:", error.message);
  return !error;
}
