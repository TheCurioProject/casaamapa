"use client";
import Link from "@/cala/components/ui/panel-link";
import { useEffect, useState } from "react";
import { CalaLogo } from "@/cala/components/brand/cala-logo";
import { LanguageToggle } from "@/cala/components/ui/language-toggle";
import { PasswordInput } from "@/cala/components/ui/password-input";
import { useI18n } from "@/cala/lib/i18n";
import { api } from "./context";

type Mode = "signin" | "invite" | "reset";

export function WelcomeAuth({
  onAuthenticated,
}: {
  /** `platform`: CALA's own team. */
  onAuthenticated: (platform: boolean) => void;
}) {
  const { t, locale } = useI18n();
  // New businesses sign up on /registro (their own isolated workspace).
  // Team members get a link from Equipo y permisos (/admin/login/?invite=…)
  // and only choose a password; the inviter created their access.
  const [mode, setMode] = useState<Mode>("signin");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState(() =>
      // Back from "Mi cuenta → Eliminar mi cuenta".
      typeof window !== "undefined" && new URLSearchParams(window.location.search).get("cuenta") === "eliminada"
        ? "Tu cuenta se cerró. Gracias por tu tiempo en CALA."
        : "",
    ),
    [activatedEmail, setActivatedEmail] = useState("");
  // They closed their workspace and it can still be taken back.
  const [closing, setClosing] = useState<{ name: string; eraseAt: string } | null>(null);
  const [invite, setInvite] = useState<{
    token: string;
    email: string;
    name: string;
  } | null>(null);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("cuenta")) window.history.replaceState(null, "", window.location.pathname);
    const token = query.get("invite");
    if (!token) return;
    let active = true;
    api<{ invite: { email: string; name: string } }>("/api/session", {
      method: "POST",
      body: JSON.stringify({ action: "invite_info", invite: token }),
    })
      .then((result) => {
        if (!active) return;
        setInvite({ token, ...result.invite });
        setMode("invite");
      })
      .catch((reason) => {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : "No se pudo abrir la invitación.",
          );
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    const form = new FormData(event.currentTarget);
    try {
      if (mode === "reset") {
        await api("/api/session", {
          method: "POST",
          body: JSON.stringify({ action: "password_reset", email: form.get("email") }),
        });
        setMode("signin");
        setSuccess(
          t("Si el correo tiene una cuenta, te enviamos un enlace para elegir una nueva contraseña. Revisa también spam."),
        );
        return;
      }
      if (mode === "invite" && invite) {
        const password = form.get("password") as string;
        if (password !== form.get("confirm")) {
          setError(t("Las contraseñas no coinciden."));
          return;
        }
        await api("/api/session", {
          method: "POST",
          body: JSON.stringify({
            action: "invite_accept",
            invite: invite.token,
            password,
          }),
        });
        // Activated: back to the normal sign-in, email already filled in.
        window.history.replaceState(null, "", window.location.pathname);
        setActivatedEmail(invite.email);
        setInvite(null);
        setMode("signin");
        setSuccess(
          t("Cuenta activada. Ahora inicia sesión con tu correo y tu nueva contraseña."),
        );
        return;
      }
      const { platform, closing: closed } = await api<{ platform?: boolean; closing?: { name: string; eraseAt: string } }>("/api/session", {
        method: "POST",
        body: JSON.stringify({
          action: "signin",
          email: form.get("email"),
          password: form.get("password"),
          ...(closing ? { recover: true } : {}),
        }),
      });
      if (closed) return setClosing(closed);
      onAuthenticated(Boolean(platform));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : t("No se pudo completar la operación."),
      );
    } finally {
      setBusy(false);
    }
  }

  const inviting = mode === "invite" && invite;
  const resetting = mode === "reset";

  return (
    <main className="welcome-auth">
      <section className="auth-story">
        <CalaLogo inverse />
        <div className="auth-story-copy">
          <p className="eyebrow">CALA</p>
          <h1>{t("Tu operación, en calma.")}</h1>
          <p>{t("Reservas, huéspedes y equipo en un solo espacio.")}</p>
        </div>
      </section>

      <section className="auth-panel">
        <form className="auth-form-card" onSubmit={handleSubmit} onChange={() => setClosing(null)}>
          <div className="auth-form-top">
            <CalaLogo />
            <LanguageToggle />
          </div>

          <h2 style={{ marginBottom: "0.1rem" }}>
            {inviting ? t("Activa tu cuenta") : resetting ? t("Recupera tu acceso") : t("Accede a tu panel")}
          </h2>
          <p style={{ marginTop: 0, marginBottom: "1.25rem" }}>
            {inviting
              ? t("Te invitaron a un equipo en CALA. Elige tu propia contraseña para activar tu cuenta.")
              : resetting
                ? t("Escribe tu correo y te enviaremos un enlace para elegir una nueva contraseña.")
                : t("Entra con el correo y la contraseña de tu cuenta CALA.")}
          </p>

          {/* ── Correo (fijo cuando viene de una invitación) ── */}
          <label>
            {t("Correo electrónico")}
            {inviting ? (
              <input
                name="email"
                type="email"
                data-format="off"
                autoComplete="username"
                value={invite.email}
                readOnly
              />
            ) : (
              <input
                key={activatedEmail}
                name="email"
                type="email"
                data-format="off"
                required
                autoComplete="username"
                maxLength={255}
                placeholder="correo@ejemplo.com"
                defaultValue={activatedEmail}
              />
            )}
          </label>

          {/* ── Contraseña ── */}
          {!resetting && <label>
            {t("Contraseña")}
            <PasswordInput
              name="password"
              autoComplete={inviting ? "new-password" : "current-password"}
              minLength={inviting ? 8 : undefined}
              placeholder={inviting ? t("Mínimo 8 caracteres") : undefined}
            />
          </label>}

          {inviting && (
            <label>
              {t("Confirmar contraseña")}
              <PasswordInput
                name="confirm"
                autoComplete="new-password"
                minLength={8}
                placeholder={t("Repite tu contraseña")}
              />
            </label>
          )}

          {closing && (
            <p className="notice warning" role="status">
              <span>
                <strong data-no-translate="">{closing.name}</strong>{" "}
                {t("está cerrado y se borrará el {date}. Hasta entonces puedes recuperarlo con todos sus datos.", {
                  date: new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", { day: "numeric", month: "long", year: "numeric" }).format(new Date(closing.eraseAt)),
                })}
              </span>
            </p>
          )}
          {error && (
            <p className="notice error" role="alert">{error}</p>
          )}
          {success && (
            <p className="notice success" role="status">{success}</p>
          )}

          <button
            className="button primary full"
            disabled={busy}
            style={{ marginTop: "0.25rem" }}
          >
            {busy
              ? inviting
                ? t("Activando…")
                : resetting
                  ? t("Enviando…")
                  : t("Entrando…")
              : inviting
                ? t("Activar mi cuenta")
                : resetting
                  ? t("Enviar enlace")
                  : closing
                    ? t("Recuperar mi espacio")
                    : t("Iniciar sesión")}
          </button>

          {!inviting && (
            <button
              type="button"
              className="button ghost full"
              style={{ marginTop: "0.5rem" }}
              onClick={() => {
                setError("");
                setSuccess("");
                setClosing(null);
                setMode(resetting ? "signin" : "reset");
              }}
            >
              {resetting ? t("Volver a iniciar sesión") : t("¿Olvidaste tu contraseña?")}
            </button>
          )}
          <p className="helper" style={{ marginTop: "0.75rem" }}>
            {inviting ? (
              t("Después iniciarás sesión con tu correo y esta contraseña.")
            ) : (
              <>
                {t("¿Eres parte de un equipo? Pide una invitación a tu administrador.")}
              </>
            )}
          </p>
          <Link href={locale === "en" ? "/en" : "/"}>{t("Volver a la web")}</Link>
        </form>
      </section>
    </main>
  );
}
