"use client";
import { useState, type InputHTMLAttributes } from "react";
import { useOptionalT } from "@/cala/lib/i18n";

/** Password field with a button to see what was typed. */
export function PasswordInput({
  style,
  ...input
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const t = useOptionalT();
  const [visible, setVisible] = useState(false);
  return (
    <span style={{ position: "relative", display: "flex", width: "100%" }}>
      <input
        required
        maxLength={256}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        {...input}
        type={visible ? "text" : "password"}
        style={{ flex: 1, minWidth: 0, ...style, paddingRight: "3.25rem" }}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? t("Ocultar contraseña") : t("Mostrar contraseña")}
        aria-pressed={visible}
        title={visible ? t("Ocultar contraseña") : t("Mostrar contraseña")}
        style={{
          position: "absolute",
          inset: "0 0 0 auto",
          width: 50,
          display: "grid",
          placeItems: "center",
          padding: 0,
          border: 0,
          borderRadius: 12,
          background: "none",
          color: visible ? "#2f7773" : "#4f4a42",
          cursor: "pointer",
        }}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
          {!visible && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  );
}
