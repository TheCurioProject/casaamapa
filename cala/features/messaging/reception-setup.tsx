"use client";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/cala/components/ui/primitives";
import { connector } from "@/cala/features/integrations/connectors";
import type { Reception } from "@/lib/cala/connectors/mail";

type Data = Reception & { endpoint: string };

/** Subdomain suggested for receiving: it never touches the mailbox of the main domain. */
const SUGGESTED = "mensajes.casaamapa.com";

/**
 * Turns on receiving OTA notices for the whole installation, once: the domain
 * Resend receives on and the webhook that brings each e-mail to CALA. Shown in
 * the message assistant to owners and admins while receiving is off.
 */
export function ReceptionSetup({ propertyId, canSetup, onReady }: { propertyId: string; canSetup: boolean; onReady: () => void }) {
  const [r, setR] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setR(await connector<Data>("mail.reception", { propertyId }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No pudimos consultar Resend.");
    }
  }, [propertyId]);
  useEffect(() => {
    if (canSetup) void load();
  }, [canSetup, load]);

  if (!canSetup)
    return (
      <div className="notice">
        <p>La recepción de mensajes aún no está activada. Pide al propietario o a un administrador que abra este asistente: se activa una sola vez para todo Casa Amapa.</p>
      </div>
    );

  async function connect(domain: string) {
    if (r?.domain && r.domain !== domain && !window.confirm(`Tu dirección de CALA cambiará de @${r.domain} a @${domain} y tendrás que actualizar el reenvío de tu correo. ¿Continuar?`)) return;
    setBusy(domain);
    setError("");
    try {
      await connector("mail.connect", { propertyId, domain });
      await load();
      onReady();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo conectar el dominio.");
    } finally {
      setBusy("");
    }
  }

  const check = (ok: boolean, text: string) => (
    <li className={ok ? "is-ok" : "is-bad"}>
      <span>{ok ? <Icon name="check" size={13} /> : <Icon name="warning" size={13} />}</span>
      {text}
    </li>
  );
  const current = r?.domains.find((d) => d.name === r.domain);
  const usable = r?.domains.filter((d) => d.receiving && d.verified) ?? [];
  const local = r ? !r.endpoint.startsWith("https://") : false;

  return (
    <div className="notice">
      <p>
        <strong>Activa la recepción de mensajes</strong>
      </p>
      <p className="muted">
        Airbnb, Booking.com, Vrbo y Expedia avisan por correo. CALA recibe esos avisos con Resend en un dominio tuyo. Se configura una sola vez.
      </p>
      {!r && !error && (
        <p className="ota-inline" role="status">
          <Icon name="spinner" size={16} /> Consultando Resend…
        </p>
      )}
      {r && (
        <ul className="ota-verify" aria-live="polite">
          {check(r.apiKey && !r.error, r.error ?? (r.apiKey ? "Clave de Resend con acceso completo" : "Falta RESEND_API_KEY en Vercel"))}
          {check(
            Boolean(current?.verified),
            r.domain ? `Dominio de recepción: @${r.domain}${current?.verified ? "" : " (sin verificar en Resend)"}` : "Falta elegir el dominio de recepción",
          )}
          {check(r.webhook, r.webhook ? "Aviso de cada correo (webhook) conectado" : "Aviso de cada correo (webhook): CALA lo crea al elegir el dominio")}
        </ul>
      )}
      {local && (
        <p className="notice warning">Esto se conecta desde el sitio publicado (https://www.casaamapa.com): Resend no puede avisar a tu computadora.</p>
      )}
      {r?.domains.map((d) => (
        <div key={d.name} className="row between wrap">
          <span>
            <strong>{d.name}</strong>{" "}
            <small className="muted">
              {!d.receiving ? "· recepción apagada en Resend" : !d.verified ? "· falta verificar el registro MX" : d.name === r.domain ? "· en uso" : "· listo para recibir"}
            </small>
          </span>
          <button type="button" className="button secondary" disabled={Boolean(busy) || local || !d.receiving || !d.verified} onClick={() => void connect(d.name)}>
            {busy === d.name ? <Icon name="spinner" size={16} /> : null}
            {d.name === r.domain ? "Reconectar" : "Usar este"}
          </button>
        </div>
      ))}
      {r && r.apiKey && !usable.length && (
        <>
          <ol className="cx-steps">
            <li>
              En{" "}
              <a href="https://resend.com/domains" target="_blank" rel="noreferrer">
                Resend → Domains
              </a>{" "}
              pulsa «Add domain» y escribe <strong>{SUGGESTED}</strong>.
            </li>
            <li>Abre ese dominio, activa «Enable Receiving» y copia los registros que muestra (el MX y los demás).</li>
            <li>Créalos en el DNS de casaamapa.com, donde administras el dominio.</li>
            <li>En Resend pulsa «I’ve added the records» y espera a que diga «Verified».</li>
            <li>Vuelve aquí, pulsa «Volver a comprobar» y luego «Usar este».</li>
          </ol>
          <p className="ota-inline bad">
            <Icon name="warning" size={16} />
            <span>
              Usa un subdominio como {SUGGESTED}. No actives la recepción en casaamapa.com: su registro MX mandaría a Resend todo el correo de tus buzones actuales.
            </span>
          </p>
        </>
      )}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="row wrap">
        <button
          type="button"
          className="button secondary"
          disabled={Boolean(busy)}
          onClick={() => {
            setR(null);
            void load();
            onReady();
          }}
        >
          <Icon name="sync" size={16} /> Volver a comprobar
        </button>
      </div>
      <p className="muted">Cada correo recibido cuenta en tu plan de Resend igual que uno enviado (el gratuito: 100 al día, 3,000 al mes).</p>
    </div>
  );
}
