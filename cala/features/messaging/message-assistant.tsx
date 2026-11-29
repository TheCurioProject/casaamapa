"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, Modal } from "@/cala/components/ui/primitives";
import Link from "@/cala/components/ui/panel-link";
import { useWorkspace } from "@/cala/features/workspace/context";
import { dateTime } from "@/cala/lib/format";
import {
  connector,
  isSelfTestEmail,
  otaGuides,
  listOf,
  timeAgo,
  useConnectorState,
  type ConnectorProvider,
} from "@/cala/features/integrations/connectors";
import { copyText, OtaMark } from "@/cala/features/integrations/calendar-assistant";
import { smtpPreset } from "@/lib/cala/connectors/smtp-presets";
import {
  gmailFilter,
  gmailForwardingUrl,
  gmailSearchUrl,
  isPersonalMicrosoft,
  mailAppFor,
  mailApps,
  noticeDomains,
  outlookRulesUrl,
  type MailApp,
} from "./mail-apps";

const steps = ["Tu correo", "Reenvío", "Comprobar", "Responder", "Listo"] as const;
/** Step where the host connects the mailbox CALA replies from. */
export const SENDER_STEP = 3;
const mailOtas: ConnectorProvider[] = ["airbnb", "booking", "vrbo", "expedia"];
/**
 * Connects only OTA guest messages, through e-mail forwarding. Made for hosts:
 * what CALA needs on its side (domain, provider, webhook) is set up by CALA's
 * team and never shown here. Every step is proven with real data.
 */
export function MessageAssistant({ onClose, initialStep = 0 }: { onClose: () => void; initialStep?: number }) {
  const { data, can } = useWorkspace();
  const propertyId = data.currentPropertyId;
  const [step, setStep] = useState(initialStep);
  const [otas, setOtas] = useState<ConnectorProvider[]>(["airbnb", "booking"]);
  const [email, setEmail] = useState("");
  const [chosenApp, setChosenApp] = useState<MailApp | null>(null);
  const [rulesDone, setRulesDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [testSince, setTestSince] = useState<string | null>(null);
  const [selfTest, setSelfTest] = useState<{ nonce: string; sentAt: string } | null>(null);
  const [selfTestSlow, setSelfTestSlow] = useState(false);
  const [senderEmail, setSenderEmail] = useState("");
  const [password, setPassword] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(465);
  const [editSender, setEditSender] = useState(false);
  const [senderProved, setSenderProved] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const forwardSince = new Date(openedAt - 30 * 60000).toISOString();
  const { state, refresh } = useConnectorState(propertyId, step === 1 || step === 2 ? 4000 : 0);
  const ready = Boolean(state?.mail.ready);
  const address = state?.inbox?.address ?? null;
  const app = chosenApp ?? mailAppFor(email);
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  const domains = noticeDomains(otas);
  const filter = gmailFilter(domains);
  const otaNames = listOf(otas.map((o) => otaGuides[o].label));
  const forwarding = state?.emails.find((e) => e.kind === "forwarding" && e.receivedAt >= forwardSince);
  const forwardingInfo = (() => {
    try {
      return forwarding?.summary ? (JSON.parse(forwarding.summary) as { code: string; link: string }) : null;
    } catch {
      return null;
    }
  })();
  const testEmails = testSince ? (state?.emails ?? []).filter((e) => e.receivedAt >= testSince) : [];
  const testOk = testEmails.find((e) => e.kind === "message");
  // Proved in the last day: no need to send (and pay for) another test.
  const selfTestOk =
    (selfTest && (state?.emails ?? []).find((e) => isSelfTestEmail(e) && Boolean(e.subject?.endsWith(selfTest.nonce)))) ||
    (state?.emails ?? []).find((e) => isSelfTestEmail(e) && Date.parse(e.receivedAt) > openedAt - 86_400_000);
  const firstMessage = state?.emails.find((e) => e.kind === "message");
  const anyForwarding = state?.emails.find((e) => e.kind === "forwarding");
  const sender = state?.sender ?? null;
  const fromEmail = (senderEmail || sender?.email || email).trim().toLowerCase();
  const fromOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(fromEmail);
  const preset = fromOk ? smtpPreset(fromEmail) : null;
  const appPassword = password.replace(/\s+/g, "");
  const showSenderForm = !sender || editSender;
  // Microsoft accounts answer with «Copiar y abrir»: there is nothing to connect.
  const noSending = fromOk && isPersonalMicrosoft(fromEmail);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }
  /** Their private address is created on its own, without a step for it. */
  const start = () =>
    run(async () => {
      if (!address) {
        await connector("inbox.enable", { propertyId });
        await refresh();
      }
      setStep(1);
    });
  const connectSender = () =>
    run(async () => {
      setSenderProved(false);
      await connector("sender.connect", {
        propertyId,
        email: fromEmail,
        password: appPassword,
        ...((advanced || !preset) && smtpHost.trim() ? { host: smtpHost.trim(), port: smtpPort } : {}),
      });
      setPassword("");
      setEditSender(false);
      setSenderProved(true);
    });
  const removeSender = () =>
    run(async () => {
      await connector("sender.remove", { propertyId });
      setSenderProved(false);
      setEditSender(false);
    });
  async function copy(key: string, text: string) {
    if (await copyText(text)) {
      setCopied(key);
      window.setTimeout(() => setCopied(""), 2500);
    }
  }
  /** CALA mails its own address: proves the whole way in without waiting for a guest. */
  const sendSelfTest = () =>
    run(async () => {
      setSelfTestSlow(false);
      setSelfTest(await connector<{ nonce: string; sentAt: string }>("inbox.selftest", { propertyId }));
      window.setTimeout(() => setSelfTestSlow(true), 60000);
    });
  function go(target: number) {
    setError("");
    // Opened straight at «Responder»: going back needs to know their e-mail first.
    const next = target > 0 && target < SENDER_STEP && !app ? 0 : target;
    if (next === 2 && !testSince) setTestSince(new Date(Date.now() - 5000).toISOString());
    if (next === 2 && !selfTest && !selfTestOk && !firstMessage && !busy) void sendSelfTest();
    if (next === 1 && step === 0) void start();
    else setStep(next);
  }
  const copyButton = (key: string, text: string, label = "Copiar") => (
    <button key={key} type="button" className="button secondary" onClick={() => void copy(key, text)}>
      <Icon name={copied === key ? "check" : "copy"} size={16} />
      {copied === key ? "Copiado" : label}
    </button>
  );
  const check = (ok: boolean, text: string, running = false) => (
    <li className={ok ? "is-ok" : running ? "is-running" : "is-bad"}>
      <span>{ok ? <Icon name="check" size={13} /> : running ? <i /> : <Icon name="warning" size={13} />}</span>
      {text}
    </li>
  );
  /** Copies and opens the right screen in one press. */
  const copyAndOpen = (key: string, text: string, href: string, label: string) => (
    <a className="button primary" href={href} target="_blank" rel="noreferrer" onClick={() => void copy(key, text)}>
      <Icon name={copied === key ? "check" : "external-link"} size={16} /> {label}
    </a>
  );
  const task = (n: number, title: string, body: ReactNode, done = false) => (
    <li className={done ? "is-done" : ""}>
      <span className="cx-task-mark" aria-hidden="true">{done ? <Icon name="check" size={14} /> : n}</span>
      <div>
        <strong>{title}</strong>
        {body}
      </div>
    </li>
  );
  const help = (
    <p className="muted cx-help">
      <span>¿Te atoras en algún paso?</span>{" "}
      <Link href="/admin/soporte" onClick={onClose}>
        Escríbenos y lo hacemos contigo
      </Link>
    </p>
  );
  const onComputer = (
    <p className="ota-inline">
      <Icon name="info" size={16} /> <span>Hazlo desde una computadora: la app del celular no muestra estas opciones. Puedes cerrar aquí y seguir después; tu dirección no cambia.</span>
    </p>
  );
  // Each step starts at its top, also on a phone.
  const body = useRef<HTMLElement>(null);
  useEffect(() => {
    body.current?.closest(".dialog-scroll")?.scrollTo({ top: 0 });
  }, [step]);
  const addressBox = address && (
    <div className="cx-copy">
      <input readOnly value={address} aria-label="Dirección de CALA" onFocus={(e) => e.currentTarget.select()} />
      {copyButton("address", address)}
    </div>
  );

  if (!can("channel.manage"))
    return (
      <Modal title="Asistente de mensajes" onClose={onClose}>
        <p>Conectar mensajes requiere el permiso «Gestionar canales». Pide a un administrador que lo haga.</p>
      </Modal>
    );

  const verified = Boolean(testOk || selfTestOk || firstMessage);
  // Nobody stays stuck because a test is slow: forwarding works on its own.
  const canSkipTest = !verified && (selfTestSlow || Boolean(error));
  const canNext = [ready && emailOk && Boolean(app), Boolean(address), verified || canSkipTest, true, true][step];

  return (
    <Modal title="Conectar mensajes" onClose={onClose} wide>
      <div className="ota">
        <ol className="ota-steps" aria-label="Progreso">
          {steps.map((label, i) => (
            <li key={label} className={`${i === step ? "is-current" : ""}${i < step ? " is-done" : ""}`} aria-current={i === step ? "step" : undefined}>
              <span>{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
              <small>{label}</small>
            </li>
          ))}
        </ol>
        <div className="ota-progress" style={{ width: `${(step / (steps.length - 1)) * 100}%` }} aria-hidden="true" />
        <section ref={body} className="ota-body ota-fwd" key={step}>
          {step === 0 && (
            <>
              <h3>Recibe aquí los mensajes de tus huéspedes</h3>
              <p className="muted">
                Cuando un huésped te escribe en Airbnb, Booking.com, Vrbo o Expedia, te llega un aviso a tu correo. Vamos a pedirle a tu correo que mande esos avisos también a CALA. Se hace una sola vez y toma unos 5 minutos.
              </p>
              {!state ? (
                <p className="ota-inline" role="status">
                  <Icon name="spinner" size={16} /> Comprobando…
                </p>
              ) : !ready ? (
                <div className="notice">
                  <p>Estamos terminando de preparar la recepción de mensajes de CALA. No tienes que hacer nada: en cuanto esté lista podrás conectarte aquí.</p>
                  <div className="row wrap">
                    <button type="button" className="button secondary" onClick={() => void refresh()}>
                      <Icon name="sync" size={16} /> Volver a comprobar
                    </button>
                    <Link className="button secondary" href="/admin/soporte" onClick={onClose}>
                      <Icon name="help" size={16} /> Escribir a soporte
                    </Link>
                  </div>
                </div>
              ) : (
                <>
                  <fieldset className="ota-fieldset">
                    <legend>¿Dónde te escriben tus huéspedes?</legend>
                    <div className="ota-grid">
                      {mailOtas.map((p) => (
                        <button
                          type="button"
                          key={p}
                          className={`ota-card${otas.includes(p) ? " is-selected" : ""}`}
                          aria-pressed={otas.includes(p)}
                          onClick={() => setOtas((o) => (o.includes(p) ? (o.length > 1 ? o.filter((x) => x !== p) : o) : [...o, p]))}
                        >
                          <OtaMark provider={p} />
                          <strong>{otaGuides[p].label}</strong>
                        </button>
                      ))}
                    </div>
                  </fieldset>
                  <label className="field">
                    <span>¿En qué correo recibes sus avisos?</span>
                    <input
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      spellCheck={false}
                      value={email}
                      placeholder="tu@correo.com"
                      aria-invalid={Boolean(email) && !emailOk}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        setChosenApp(null);
                      }}
                    />
                  </label>
                  <p className="muted">{`Es el correo con el que entras a ${otaNames}.`}</p>
                  {emailOk && (
                    <fieldset className="ota-fieldset">
                      <legend>¿Dónde abres ese correo?</legend>
                      <div className="ota-grid">
                        {mailApps.map(([key, label, hint]) => (
                          <button type="button" key={key} className={`ota-card${app === key ? " is-selected" : ""}`} aria-pressed={app === key} onClick={() => setChosenApp(key)}>
                            <strong>{label}</strong>
                            <small>{hint}</small>
                          </button>
                        ))}
                      </div>
                    </fieldset>
                  )}
                  {address && (
                    <button type="button" className="button secondary" onClick={() => go(SENDER_STEP)}>
                      <Icon name="email" size={16} />
                      {sender ? `Responder desde ${sender.email}` : "Responder desde tu correo"}
                    </button>
                  )}
                </>
              )}
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
            </>
          )}
          {step === 1 && address && (
            <>
              <h3>{app === "yahoo" ? "Yahoo necesita un paso antes" : "Pide a tu correo que avise a CALA"}</h3>
              {app === "gmail" && (
                <>
                  {onComputer}
                  <ol className="cx-tasks">
                    {task(
                      1,
                      "Dale a Gmail tu dirección de CALA",
                      <>
                        {addressBox}
                        {copyAndOpen("address-open", address, gmailForwardingUrl(email), "Copiar dirección y abrir Gmail")}
                        <p className="muted">En Gmail pulsa «Agregar una dirección de reenvío», pega la dirección y acepta las dos ventanas que aparecen.</p>
                      </>,
                      Boolean(anyForwarding),
                    )}
                    {task(
                      2,
                      "Confirma el permiso",
                      forwardingInfo ? (
                        <>
                          {forwardingInfo.link ? (
                            <a className="button primary" href={forwardingInfo.link} target="_blank" rel="noreferrer">
                              <Icon name="external-link" size={16} /> Confirmar en Gmail
                            </a>
                          ) : (
                            <p>Escribe este código en Gmail, en la misma pantalla, y pulsa «Verificar».</p>
                          )}
                          {forwardingInfo.code && (
                            <p className="cx-code">
                              <strong>{forwardingInfo.code}</strong> {copyButton("code", forwardingInfo.code, "Copiar código")}
                            </p>
                          )}
                          <p className="muted">Gmail pidió tu permiso. Pulsa «Confirmar» en la página que se abre.</p>
                        </>
                      ) : anyForwarding ? (
                        <p className="muted">{`Gmail pidió tu permiso ${timeAgo(anyForwarding.receivedAt)}. Si ya lo confirmaste, sigue al paso 3.`}</p>
                      ) : (
                        <p className="ota-inline" role="status">
                          <Icon name="spinner" size={16} /> Esperando a Gmail: el botón para confirmar aparecerá aquí solo.
                        </p>
                      ),
                      Boolean(anyForwarding && !forwardingInfo),
                    )}
                    {task(
                      3,
                      "Elige qué avisos se envían",
                      <>
                        {copyAndOpen("filter", filter, gmailSearchUrl(email, filter), "Abrir la búsqueda en Gmail")}
                        <ol className="cx-steps">
                          <li>Verás tus avisos ya buscados. Pulsa el icono de opciones, a la derecha de la barra de búsqueda.</li>
                          <li>Abajo, pulsa «Crear filtro».</li>
                          <li>Marca «Reenviarlo a», elige la dirección de CALA y pulsa «Crear filtro».</li>
                        </ol>
                        <details className="cx-more">
                          <summary>¿No se llenó la búsqueda?</summary>
                          <p className="muted">Pega esto en la barra de búsqueda de Gmail:</p>
                          <div className="cx-copy">
                            <input readOnly value={filter} aria-label="Filtro de Gmail" onFocus={(e) => e.currentTarget.select()} />
                            {copyButton("filter-copy", filter)}
                          </div>
                        </details>
                        <p className="muted">Así CALA recibe solo los avisos de tus plataformas, nunca tu correo personal.</p>
                      </>,
                      rulesDone,
                    )}
                  </ol>
                </>
              )}
              {app === "outlook" && (
                <>
                  {onComputer}
                  <ol className="cx-tasks">
                    {task(
                      1,
                      "Abre las reglas de Outlook",
                      <>
                        {addressBox}
                        {copyAndOpen("address-open", address, outlookRulesUrl(email), "Copiar dirección y abrir Outlook")}
                        <p className="muted">Pulsa «Agregar nueva regla» y ponle de nombre CALA.</p>
                      </>,
                    )}
                    {task(
                      2,
                      "Elige qué avisos se envían",
                      <>
                        <p className="muted">En la condición elige «La dirección del remitente incluye» y agrega, uno por uno:</p>
                        <div className="row wrap">{domains.map((d) => copyButton(d, d, d))}</div>
                      </>,
                    )}
                    {task(
                      3,
                      "Envíalos a CALA",
                      <p className="muted">En la acción elige «Redirigir a», pega tu dirección de CALA y guarda. Usa «Redirigir», no «Reenviar»: así puedes responder desde CALA.</p>,
                      rulesDone,
                    )}
                  </ol>
                  {!isPersonalMicrosoft(email) && <p className="muted">Si es un correo de empresa y Outlook no lo permite, pide a quien lo administra que active el reenvío externo.</p>}
                </>
              )}
              {app === "yahoo" && (
                <>
                  <p>Yahoo solo reenvía avisos en su plan de pago. Lo más sencillo es usar otro correo:</p>
                  <ol className="cx-tasks">
                    {task(1, "Usa un correo de Gmail u Outlook", <p className="muted">{`Entra a ${otaNames} y cambia el correo de tu cuenta por uno de Gmail u Outlook. Si no tienes, crearlo es gratis.`}</p>)}
                    {task(
                      2,
                      "Vuelve aquí con ese correo",
                      <button type="button" className="button secondary" onClick={() => go(0)}>
                        Escribir otro correo
                      </button>,
                    )}
                  </ol>
                  <p className="muted">Mientras tanto, reenvía a mano a tu dirección de CALA los avisos que quieras ver en la bandeja:</p>
                  {addressBox}
                </>
              )}
              {(app === "icloud" || app === "other") && (
                <ol className="cx-tasks">
                  {task(
                    1,
                    "Abre las reglas de tu correo",
                    app === "icloud" ? (
                      <>
                        {copyAndOpen("address-open", address, "https://www.icloud.com/mail/", "Copiar dirección y abrir iCloud")}
                        <p className="muted">En iCloud.com abre Ajustes → Reglas → Agregar regla. En iPhone: Ajustes → tu nombre → iCloud → Mail → Reglas.</p>
                      </>
                    ) : (
                      <p className="muted">En la configuración de tu correo busca «Reglas», «Filtros» o «Reenvío».</p>
                    ),
                  )}
                  {task(
                    2,
                    "Elige qué avisos se envían",
                    <>
                      <p className="muted">Crea una regla para los correos cuyo remitente contenga estos textos (si tu correo pide uno por regla, crea una por cada texto):</p>
                      <div className="row wrap">{domains.map((d) => copyButton(d, d, d))}</div>
                    </>,
                  )}
                  {task(
                    3,
                    "Envíalos a CALA",
                    <>
                      <p className="muted">Como acción elige redirigir o reenviar a tu dirección de CALA y guarda. Si ves «Redirigir», es la mejor opción.</p>
                      {addressBox}
                      {forwardingInfo && (
                        <div className="notice success">
                          <p>Tu correo pidió confirmar la dirección:</p>
                          {forwardingInfo.code && (
                            <p className="cx-code">
                              <strong>{forwardingInfo.code}</strong> {copyButton("code", forwardingInfo.code, "Copiar código")}
                            </p>
                          )}
                          {forwardingInfo.link && (
                            <a className="button primary" href={forwardingInfo.link} target="_blank" rel="noreferrer">
                              <Icon name="external-link" size={16} /> Confirmar la dirección
                            </a>
                          )}
                        </div>
                      )}
                    </>,
                    rulesDone,
                  )}
                </ol>
              )}
              {app !== "yahoo" && (
                <label className={`ota-check${rulesDone ? " is-checked" : ""}`}>
                  <input type="checkbox" checked={rulesDone} onChange={(e) => setRulesDone(e.target.checked)} />
                  <span className="ota-check-box">
                    <Icon name="check" size={14} />
                  </span>
                  <span>Listo, ya hice los tres pasos</span>
                </label>
              )}
              {help}
            </>
          )}
          {step === 2 && (
            <>
              <h3>Comprobemos que todo llega</h3>
              <p className="muted">{`CALA se manda un correo de prueba. No hace falta esperar a que escriba un huésped: los avisos de ${otaNames} llegarán solos.`}</p>
              <ul className="ota-verify" aria-live="polite">
                {check(
                  verified,
                  selfTestOk
                    ? `Tu dirección de CALA recibe correos (comprobado ${timeAgo(selfTestOk.receivedAt)})`
                    : verified
                      ? "Tu dirección de CALA recibe correos"
                      : selfTest
                        ? "Correo de prueba enviado, esperando que llegue a CALA…"
                        : busy
                          ? "Enviando el correo de prueba…"
                          : "Falta enviar el correo de prueba",
                  !verified && (busy || Boolean(selfTest)),
                )}
                {app === "gmail" &&
                  check(
                    Boolean(anyForwarding),
                    anyForwarding
                      ? `Gmail pidió permiso para enviar a CALA (${timeAgo(anyForwarding.receivedAt)})`
                      : "Gmail aún no pide permiso: vuelve al paso anterior y agrega tu dirección de CALA",
                  )}
                {firstMessage &&
                  check(true, `Ya llegó un mensaje de ${otaGuides[firstMessage.provider ?? "other"].label}: «${firstMessage.summary ?? firstMessage.subject ?? ""}»`)}
              </ul>
              {selfTest && !verified && selfTestSlow && (
                <div className="notice warning">
                  <p>El correo de prueba tarda más de lo normal. Puedes enviarlo otra vez o continuar: lo que llegue aparecerá en Mensajes.</p>
                </div>
              )}
              {!busy && (selfTestSlow || !selfTest || error) && !verified && (
                <button type="button" className="button secondary" onClick={() => void sendSelfTest()}>
                  <Icon name="sync" size={16} /> {selfTest ? "Volver a enviar la prueba" : "Enviar correo de prueba"}
                </button>
              )}
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              <details className="cx-more">
                <summary>¿Quieres ver un mensaje real ahora?</summary>
                <p className="muted">Busca en tu correo un aviso que ya tengas, por ejemplo «Nuevo mensaje de…», y reenvíalo a tu dirección de CALA. Aparecerá aquí en unos segundos.</p>
                {addressBox}
              </details>
              {testEmails.filter((e) => !isSelfTestEmail(e)).length > 0 && (
                <ul className="cx-mail-log">
                  {testEmails
                    .filter((e) => !isSelfTestEmail(e))
                    .map((e) => (
                      <li key={e.id}>
                        <strong>{e.subject || "(sin asunto)"}</strong>
                        <small>
                          {e.from} · {dateTime(e.receivedAt)} ·{" "}
                          {e.kind === "message" ? "en la bandeja" : e.kind === "forwarding" ? "confirmación de reenvío" : "no es de una OTA"}
                        </small>
                      </li>
                    ))}
                </ul>
              )}
              {help}
            </>
          )}
          {step === SENDER_STEP && (
            <>
              <h3>Responde sin salir de CALA (opcional)</h3>
              <p className="muted">Puedes saltar este paso: sin él, CALA copia tu respuesta y abre la conversación en la plataforma para que la pegues.</p>
              <p className="muted">
                {`Para enviar desde CALA, la respuesta tiene que salir del correo con el que entras a ${otaNames}. Llegará al chat de la reserva y tendrás copia en tus Enviados.`}
              </p>
              {sender && (
                <ul className="ota-verify" aria-live="polite">
                  {check(true, `CALA responde desde ${sender.email} · comprobado ${timeAgo(sender.verifiedAt)}`)}
                  {senderProved && check(true, `Te enviamos un correo de prueba a ${sender.email}. Búscalo en tu bandeja: confirma que CALA puede enviar.`)}
                  {sender.otaAddress &&
                    (sender.otaAddress === sender.email.toLowerCase()
                      ? check(true, `Es el mismo correo al que te escriben las OTAs (${sender.otaAddress}).`)
                      : check(false, `Las OTAs te escriben a ${sender.otaAddress}, no a ${sender.email}: rechazarán estas respuestas. Conecta ${sender.otaAddress}.`))}
                </ul>
              )}
              {sender && !editSender && (
                <div className="row">
                  <button type="button" className="button secondary" disabled={busy} onClick={() => setEditSender(true)}>
                    <Icon name="key" size={16} /> Cambiar correo o contraseña
                  </button>
                  <button type="button" className="button secondary" disabled={busy} onClick={() => void removeSender()}>
                    <Icon name="trash" size={16} /> Desconectar
                  </button>
                </div>
              )}
              {showSenderForm && (
                <>
                  <label className="field">
                    <span>Correo registrado en tus OTAs</span>
                    <input
                      inputMode="email"
                      autoComplete="email"
                      spellCheck={false}
                      value={senderEmail || sender?.email || email}
                      placeholder="tu@correo.com"
                      aria-invalid={Boolean(fromEmail) && !fromOk}
                      onChange={(e) => setSenderEmail(e.target.value)}
                    />
                  </label>
                  {noSending ? (
                    <div className="notice">
                      <p>Outlook y Hotmail no permiten que otras aplicaciones envíen por ti. No pasa nada: recibes todo aquí y respondes con «Copiar y abrir».</p>
                    </div>
                  ) : (
                  <>
                  {fromOk && preset?.provider === "google" && (
                    <ol className="cx-steps">
                      {preset.label.startsWith("TELUS") && <li>{`Si Google te pide iniciar sesión, entra con ${fromEmail} y tu contraseña de TELUS.`}</li>}
                      <li>
                        Abre <a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noreferrer">tu cuenta de Google</a> y activa la «Verificación en dos pasos» si aún no lo está.
                      </li>
                      <li>
                        Abre <a href={preset.appPasswordUrl} target="_blank" rel="noreferrer">Contraseñas de aplicaciones</a>, escribe «CALA» como nombre y pulsa «Crear».
                      </li>
                      <li>Google te muestra 16 letras. Cópialas y pégalas aquí abajo (los espacios no importan).</li>
                    </ol>
                  )}
                  {fromOk && preset && preset.provider !== "google" && (
                    <ol className="cx-steps">
                      <li>
                        Crea una contraseña de aplicación en <a href={preset.appPasswordUrl} target="_blank" rel="noreferrer">{`tu cuenta de ${preset.label}`}</a> con el nombre «CALA».
                      </li>
                      <li>Pégala aquí abajo.</li>
                    </ol>
                  )}
                  {fromOk && !preset && (
                    <p className="muted">
                      No reconocemos este correo. Si tu empresa te dio los datos del servidor de salida, escríbelos en «Ajustes avanzados»; si no, continúa sin este paso.
                    </p>
                  )}
                  <label className="field">
                    <span>{preset ? "Contraseña de aplicación" : "Contraseña"}</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      spellCheck={false}
                      value={password}
                      placeholder={preset?.provider === "google" ? "abcd efgh ijkl mnop" : ""}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </label>
                  {preset?.provider === "google" && appPassword.length > 0 && appPassword.length !== 16 && !advanced && (
                    <p className="ota-inline bad">
                      <Icon name="warning" size={16} /> {`La contraseña de aplicación de Google tiene 16 letras (tienes ${appPassword.length}).`}
                    </p>
                  )}
                  <details
                    className="cx-advanced"
                    open={advanced || (fromOk && !preset)}
                    onToggle={(e) => {
                      const open = (e.currentTarget as HTMLDetailsElement).open;
                      setAdvanced(open);
                      if (open && !smtpHost) {
                        setSmtpHost(preset?.host ?? "");
                        setSmtpPort(preset?.port ?? 587);
                      }
                    }}
                  >
                    <summary>Ajustes avanzados</summary>
                    <div className="row">
                      <label className="field">
                        <span>Servidor de salida (SMTP)</span>
                        <input spellCheck={false} value={smtpHost} placeholder="smtp.ejemplo.com" onChange={(e) => setSmtpHost(e.target.value)} />
                      </label>
                      <label className="field">
                        <span>Puerto</span>
                        <select value={smtpPort} onChange={(e) => setSmtpPort(Number(e.target.value))}>
                          <option value={465}>465 (SSL)</option>
                          <option value={587}>587 (STARTTLS)</option>
                          <option value={2525}>2525</option>
                        </select>
                      </label>
                    </div>
                    {preset?.label.startsWith("TELUS") && (
                      <p className="muted">
                        Si Google no te deja crear contraseñas de aplicación, prueba con el servidor antiguo de TELUS: smtp.telus.net, puerto 465, y tu contraseña normal de TELUS.
                      </p>
                    )}
                  </details>
                  <div className="row">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy || !fromOk || appPassword.length < 4 || ((advanced || !preset) && !smtpHost.trim())}
                      onClick={() => void connectSender()}
                    >
                      {busy ? <Icon name="spinner" size={16} /> : <Icon name="email" size={16} />}
                      {busy ? "Comprobando tu correo…" : "Conectar y enviar prueba"}
                    </button>
                    {sender && editSender && (
                      <button type="button" className="button secondary" disabled={busy} onClick={() => setEditSender(false)}>
                        Cancelar
                      </button>
                    )}
                  </div>
                  <p className="muted">
                    CALA guarda la contraseña cifrada y solo la usa para enviar tus respuestas. Puedes quitarla cuando quieras desde la cuenta de tu correo.
                  </p>
                  </>
                  )}
                </>
              )}
              {error && (
                <p className="notice error" role="alert">
                  {error}
                </p>
              )}
              {sender && preset?.provider === "google" && (
                <details className="cx-more">
                  <summary>Opcional: enterarte si una plataforma rechaza tu respuesta</summary>
                  <p className="muted">Cambia la búsqueda de tu filtro de Gmail por esta, que también incluye los avisos de rechazo:</p>
                  <div className="cx-copy">
                    <input readOnly value={gmailFilter([...domains, "mailer-daemon"])} aria-label="Filtro con avisos de rebote" onFocus={(e) => e.currentTarget.select()} />
                    {copyButton("bounce-filter", gmailFilter([...domains, "mailer-daemon"]))}
                  </div>
                </details>
              )}
              {help}
            </>
          )}
          {step === 4 && (
            <div className="ota-done">
              <span className="ota-done-mark" aria-hidden="true">
                <Icon name="check" size={34} />
              </span>
              <h3>{testOk ? "Los mensajes de tus OTAs ya llegan a CALA" : "Tu bandeja de mensajes está lista"}</h3>
              <ol className="ota-next">
                {!testOk && <li>El primer mensaje aparecerá en Mensajes en cuanto un huésped te escriba.</li>}
                <li>Cada mensaje aparece en Mensajes, unido a su reserva cuando CALA la reconoce.</li>
                {sender ? (
                  <>
                    <li>{`Para responder, escribe en CALA (con plantillas si quieres) y pulsa «Enviar»: sale desde ${sender.email} y llega al chat de la reserva en la OTA.`}</li>
                    <li>Si una OTA rechaza una respuesta, CALA la marca como «No entregado» y te deja copiarla y abrir esa conversación para enviarla allí.</li>
                  </>
                ) : (
                  <>
                    <li>Para responder, escribe en CALA (con plantillas si quieres) y pulsa «Copiar y abrir en Airbnb» (o la OTA que sea): se abre esa conversación con tu texto copiado; solo pegas y envías.</li>
                    <li>Si prefieres enviar sin salir de CALA, conecta tu correo en el paso «Responder».</li>
                  </>
                )}
              </ol>
              <button type="button" className="button primary" onClick={onClose}>
                Ir a la bandeja
              </button>
            </div>
          )}
        </section>
        {step < 4 && (
          <footer className="ota-foot">
            {step > 0 ? (
              <button type="button" className="button secondary" disabled={busy} onClick={() => go(step - 1)}>
                <Icon name="chevron-left" size={16} />
                Atrás
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="button primary" disabled={!canNext || busy} onClick={() => go(step + 1)}>
              {step === 2 ? (verified ? "Verificado, continuar" : canSkipTest ? "Continuar sin esperar" : "Comprobando…") : step === SENDER_STEP && !sender ? "Ahora no, continuar" : "Continuar"}
              <Icon name={busy && step === 0 ? "spinner" : "chevron-right"} size={16} />
            </button>
          </footer>
        )}
      </div>
    </Modal>
  );
}
