"use client";
import { useId, useState } from "react";
import { Icon, Modal } from "@/cala/components/ui/primitives";
import { useI18n } from "@/cala/lib/i18n";
import { CANCEL_REASONS, reasonLabel, type CancelReason } from "@/lib/cala/cancellation";

/** One tap and, if they like, a sentence. */
export function ReasonFields({
  reason,
  onReason,
  comment,
  onComment,
}: {
  reason: CancelReason | "";
  onReason: (reason: CancelReason) => void;
  comment: string;
  onComment: (comment: string) => void;
}) {
  const { t } = useI18n();
  const name = useId();
  return (
    <>
      <fieldset className="cancel-reasons">
        <legend>{t("¿Por qué te vas?")}</legend>
        {CANCEL_REASONS.map((key) => (
          <label key={key}>
            <input type="radio" name={name} value={key} checked={reason === key} onChange={() => onReason(key)} required />
            <span>{t(reasonLabel(key))}</span>
          </label>
        ))}
      </fieldset>
      <label className="field">
        <span>{t("¿Algo que debamos saber? (opcional)")}</span>
        <textarea value={comment} onChange={(e) => onComment(e.target.value)} maxLength={1000} rows={3} />
      </label>
    </>
  );
}

export function CancelDialog({
  title,
  intro,
  submit,
  danger = false,
  onSubmit,
  onClose,
}: {
  title: string;
  intro: string;
  submit: string;
  danger?: boolean;
  onSubmit: (reason: CancelReason, comment: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState<CancelReason | "">("");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !reason) return;
          setBusy(true);
          setError("");
          try {
            await onSubmit(reason, comment);
          } catch (e) {
            setError(e instanceof Error ? e.message : t("No se pudo completar la operación."));
            setBusy(false);
          }
        }}
      >
        <p className="muted cancel-intro">{intro}</p>
        <ReasonFields reason={reason} onReason={setReason} comment={comment} onComment={setComment} />
        {error && (
          <div className="notice error" role="alert">
            {error}
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            {danger ? t("Quedarme en CALA") : t("Ahora no")}
          </button>
          <button className={`button ${danger ? "danger" : "primary"}`} disabled={busy || !reason}>
            {busy ? (
              <>
                <Icon name="spinner" /> {t("Un momento…")}
              </>
            ) : (
              submit
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
