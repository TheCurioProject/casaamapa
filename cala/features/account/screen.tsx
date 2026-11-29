"use client";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { PasswordInput } from "@/cala/components/ui/password-input";
import { Icon, SectionTitle } from "@/cala/components/ui/primitives";
import { dropAlerts } from "@/cala/lib/push-device";
import { announceSignOut } from "@/cala/lib/session-mark";
import { api, useWorkspace } from "@/cala/features/workspace/context";
import { useI18n } from "@/cala/lib/i18n";
import { DeleteAccount } from "./delete-account";

export type AccountData = {
  email: string;
  firstName: string;
  lastName: string;
  pendingEmail: string | null;
  /** CALA's own team: they leave it before deleting the account. */
  staff?: boolean;
  workspaces: {
    id: string;
    name: string;
    role: string;
    closes: boolean;
    members: number;
    properties: number;
    reservations: number;
    guests: number;
    billed: boolean;
  }[];
};

export const accountCall = <T,>(input: Record<string, unknown>, label: string, timeout = 25000) =>
  api<T>(
    "/api/account",
    { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(timeout) },
    { kind: "save", label },
  );

/** One card with its own form: busy state and error stay inside. */
function Card({
  title,
  description,
  submit,
  onSubmit,
  extra,
  children,
}: {
  title: string;
  description: ReactNode;
  submit: string;
  onSubmit: (form: FormData, reset: () => void) => Promise<void>;
  extra?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      await onSubmit(new FormData(form), () => form.reset());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel settings-section account-card">
      <div className="account-card-head">
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <form onSubmit={handle}>
        {children}
        {error && (
          <div className="notice error" role="alert">
            {error}
          </div>
        )}
        <div className="account-actions">
          <button className="button primary" disabled={busy}>
            {busy ? (
              <>
                <Icon name="spinner" /> {t("Guardando…")}
              </>
            ) : (
              submit
            )}
          </button>
          {extra}
        </div>
      </form>
    </section>
  );
}

export function PasswordField({
  name,
  label,
  fresh = false,
  help,
}: {
  name: string;
  label: string;
  /** A password being chosen, not the one in use. */
  fresh?: boolean;
  help?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <PasswordInput
        name={name}
        autoComplete={fresh ? "new-password" : "current-password"}
        minLength={fresh ? 8 : undefined}
      />
      {help && <small>{help}</small>}
    </label>
  );
}

export function Account() {
  const { notify, refresh } = useWorkspace();
  const { t } = useI18n();
  const [account, setAccount] = useState<AccountData | null>(null);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      setAccount(await api<AccountData>("/api/account"));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No pudimos leer tu cuenta. Inténtalo de nuevo.");
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  const patch = (change: Partial<AccountData>) => setAccount((a) => (a ? { ...a, ...change } : a));
  const owner = account?.workspaces.some((w) => w.closes);

  return (
    <>
      <SectionTitle
        eyebrow={t("SOLO PARA TI")}
        title={t("Mi cuenta")}
        description={t("Tu nombre, cómo entras a CALA y el control de tus datos.")}
      />
      {error && (
        <div className="notice error" role="alert">
          <span>{error}</span>
          <button className="button secondary" onClick={() => void load()}>
            {t("Reintentar")}
          </button>
        </div>
      )}
      {!account ? (
        !error && <p className="muted">{t("Cargando tu cuenta…")}</p>
      ) : (
        <div className="account-screen">
          <Card
            title={t("Nombre y apellidos")}
            description={t("Así te ve tu equipo en CALA.")}
            submit={t("Guardar nombre")}
            onSubmit={async (form) => {
              const saved = await accountCall<{ firstName: string; lastName: string }>(
                { action: "profile", firstName: form.get("firstName"), lastName: form.get("lastName") },
                "Guardando cambios…",
              );
              patch(saved);
              notify(t("Nombre actualizado."));
              await refresh().catch(() => {});
            }}
          >
            <div className="form-grid">
              <label className="field">
                <span>{t("Nombre")}</span>
                <input
                  name="firstName"
                  autoComplete="given-name"
                  defaultValue={account.firstName}
                  maxLength={60}
                  required
                />
              </label>
              <label className="field">
                <span>{t("Apellidos")}</span>
                <input name="lastName" autoComplete="family-name" defaultValue={account.lastName} maxLength={80} />
              </label>
            </div>
          </Card>

          <Email account={account} patch={patch} onChanged={refresh} />

          <Card
            title={t("Contraseña")}
            description={t("Al cambiarla cerramos tu sesión en tus otros dispositivos y te avisamos por correo.")}
            submit={t("Cambiar contraseña")}
            onSubmit={async (form, reset) => {
              const password = String(form.get("password"));
              if (password !== form.get("confirm")) throw new Error(t("Las contraseñas no coinciden."));
              const { signedIn } = await accountCall<{ signedIn: boolean }>(
                { action: "password", current: form.get("current"), password },
                "Cambiando tu contraseña…",
              );
              reset();
              if (!signedIn) {
                announceSignOut();
                await dropAlerts();
                return window.location.replace("/admin/login/");
              }
              notify(t("Contraseña actualizada. Tus otros dispositivos tendrán que entrar de nuevo."));
            }}
          >
            <PasswordField name="current" label={t("Contraseña actual")} />
            <div className="form-grid">
              <PasswordField name="password" label={t("Nueva contraseña")} fresh help={t("Mínimo 8 caracteres.")} />
              <PasswordField name="confirm" label={t("Confirma la nueva contraseña")} fresh />
            </div>
          </Card>

          {!account.staff && !owner && (
          <section className="panel settings-section account-card account-danger">
            <div className="account-card-head">
              <h2>{t("Eliminar mi cuenta")}</h2>
              <p>
                {owner
                  ? t(
                      "Borra tu cuenta, tu espacio y todos sus datos: propiedades, reservas, huéspedes, pagos, mensajes y documentos. Se cierra al momento; tienes 7 días para recuperarlo antes de que se borre.",
                    )
                  : t(
                      "Borra tu cuenta y tu acceso. El espacio sigue abierto para tu equipo, con el historial de lo que hiciste.",
                    )}
              </p>
            </div>
            <div className="account-actions">
              <button className="button danger-outline" onClick={() => setDeleting(true)}>
                <Icon name="trash" />
                {t("Eliminar mi cuenta")}
              </button>
            </div>
          </section>
          )}
        </div>
      )}
      {deleting && account && (
        <DeleteAccount
          account={account}
          onClose={() => {
            setDeleting(false);
            void load();
          }}
        />
      )}
    </>
  );
}

/** Two steps: password and new address, then the code sent there. */
function Email({
  account,
  patch,
  onChanged,
}: {
  account: AccountData;
  patch: (change: Partial<AccountData>) => void;
  onChanged: () => Promise<void>;
}) {
  const { notify } = useWorkspace();
  const { t } = useI18n();
  // Only to send the code again without asking for everything a second time.
  const [request, setRequest] = useState<{ email: string; current: string } | null>(null);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (!wait) return;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  async function send(input: { email: string; current: string }) {
    const { pendingEmail } = await accountCall<{ pendingEmail: string }>(
      { action: "email_start", ...input },
      "Enviando código…",
    );
    setRequest(input);
    setWait(60);
    patch({ pendingEmail });
  }

  if (account.pendingEmail)
    return (
      <Card
        key="code"
        title={t("Confirma tu nuevo correo")}
        description={
          <>
            {t("Enviamos un código de 6 números a")}{" "}
            <strong data-no-translate="">{account.pendingEmail}</strong>.{" "}
            {t("Caduca en 10 minutos. Revisa también spam.")}
          </>
        }
        submit={t("Confirmar correo")}
        onSubmit={async (form) => {
          const { email } = await accountCall<{ email: string }>(
            { action: "email_finish", code: String(form.get("code")).replace(/\D/g, "") },
            "Confirmando tu correo…",
          );
          setRequest(null);
          patch({ email, pendingEmail: null });
          notify(t("Correo actualizado. Desde ahora entras con {email}.", { email }));
          await onChanged().catch(() => {});
        }}
        extra={
          <>
            {request && (
              <button
                type="button"
                className="button secondary"
                disabled={wait > 0}
                onClick={() =>
                  void send(request)
                    .then(() => notify(t("Te enviamos un código nuevo.")))
                    .catch((e: Error) => notify(e.message, "error"))
                }
              >
                {wait > 0 ? t("Reenviar en {seconds} s", { seconds: wait }) : t("Reenviar código")}
              </button>
            )}
            <button
              type="button"
              className="button secondary"
              onClick={() =>
                void accountCall({ action: "email_cancel" }, "Cancelando…")
                  .then(() => {
                    setRequest(null);
                    patch({ pendingEmail: null });
                  })
                  .catch((e: Error) => notify(e.message, "error"))
              }
            >
              {t("Cancelar")}
            </button>
          </>
        }
      >
        <label className="field account-code">
          <span>{t("Código de 6 números")}</span>
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            autoFocus
          />
        </label>
      </Card>
    );

  return (
    <Card
      key="address"
      title={t("Correo")}
      description={
        <>
          {t("Hoy entras con")} <strong data-no-translate="">{account.email}</strong>.{" "}
          {t("Enviaremos un código al correo nuevo; hasta confirmarlo, nada cambia.")}
        </>
      }
      submit={t("Enviar código")}
      onSubmit={(form) => send({ email: String(form.get("email")), current: String(form.get("current")) })}
    >
      <div className="form-grid">
        <label className="field">
          <span>{t("Correo nuevo")}</span>
          <input name="email" type="email" autoComplete="email" maxLength={255} required />
        </label>
        <PasswordField name="current" label={t("Contraseña actual")} />
      </div>
    </Card>
  );
}
