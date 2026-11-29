"use client";
import { useState } from "react";
import { dropAlerts } from "@/cala/lib/push-device";
import { announceSignOut } from "@/cala/lib/session-mark";
import { Icon, Modal } from "@/cala/components/ui/primitives";
import { browserPreferences } from "@/cala/lib/browser-preferences";
import { useI18n } from "@/cala/lib/i18n";
import { ReasonFields } from "./cancel-form";
import type { CancelReason } from "@/lib/cala/cancellation";
import { accountCall, PasswordField, type AccountData } from "./screen";

/** Says exactly what goes, then asks for the password and a typed word. */
export function DeleteAccount({ account, onClose }: { account: AccountData; onClose: () => void }) {
  const { t } = useI18n();
  const [word, setWord] = useState("");
  const [reason, setReason] = useState<CancelReason | "">("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const expected = t("ELIMINAR");
  const closing = account.workspaces.filter((w) => w.closes);
  const leaving = account.workspaces.filter((w) => !w.closes);
  return (
    <Modal title={t("Eliminar mi cuenta")} onClose={() => !busy && onClose()}>
      <form
        className="account-delete"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const current = new FormData(event.currentTarget).get("current");
          setBusy(true);
          setError("");
          try {
            await accountCall(
              { action: "delete", current, closing: closing.map((w) => w.id), reason: reason || "undisclosed", comment },
              "Eliminando tu cuenta…",
              90000,
            );
            browserPreferences.removeItem("cala-scope");
            announceSignOut();
            await dropAlerts();
            window.location.replace("/admin/login/?cuenta=eliminada");
          } catch (reason) {
            setError(reason instanceof Error ? reason.message : t("No se pudo completar la operación."));
            setBusy(false);
          }
        }}
      >
        {closing.map((w) => (
          <div className="account-delete-space" key={w.id}>
            <strong data-no-translate="">{w.name}</strong>
            <p>{t("Se cierra hoy y se borra por completo en 7 días:")}</p>
            <ul>
              <li>
                {t("{properties} propiedades, {reservations} reservas y {guests} huéspedes", {
                  properties: w.properties,
                  reservations: w.reservations,
                  guests: w.guests,
                })}
              </li>
              <li>{t("Pagos, tarifas, mensajes, calendarios conectados y documentos")}</li>
              {w.members > 0 && (
                <li>{t("El acceso de las otras personas de tu equipo: {count}", { count: w.members })}</li>
              )}
              {w.billed && (
                <li>{t("Tu suscripción se cancela hoy, sin más cobros ni reembolso del periodo ya pagado")}</li>
              )}
            </ul>
          </div>
        ))}
        {leaving.map((w) => (
          <div className="account-delete-space leaving" key={w.id}>
            <strong data-no-translate="">{w.name}</strong>
            <p>{t("Pierdes el acceso. El espacio sigue abierto para el resto del equipo.")}</p>
          </div>
        ))}
        <div className="notice warning">
          <Icon name="warning" size={18} />
          <span>{closing.length
              ? t("Durante 7 días puedes recuperarlo entrando con tu correo y contraseña. Después, nadie puede recuperar estos datos.")
              : t("Tu cuenta se elimina hoy y no se puede recuperar.")}</span>
        </div>
        {closing.length > 0 && (
          <>
            <ReasonFields reason={reason} onReason={setReason} comment={comment} onComment={setComment} />
            <p className="muted account-delete-anon">{t("Guardamos tu respuesta sin tu nombre ni el de tu alojamiento.")}</p>
          </>
        )}
        <PasswordField name="current" label={t("Tu contraseña")} />
        <label className="field">
          <span>{t("Escribe {word} para confirmar", { word: expected })}</span>
          <input
            value={word}
            onChange={(e) => setWord(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            required
          />
        </label>
        {error && (
          <div className="notice error" role="alert">
            {error}
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            {t("Cancelar")}
          </button>
          <button className="button danger" disabled={busy || (closing.length > 0 && !reason) || word.trim().toUpperCase() !== expected}>
            {busy ? (
              <>
                <Icon name="spinner" /> {t("Eliminando…")}
              </>
            ) : (
              t("Eliminar mi cuenta")
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
