"use client";
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
import "@/cala/site/device.css";
import "@/cala/styles/tour.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/cala/components/ui/primitives";
import { chaptersFor, firstStepsFor, type ChapterId } from "@/cala/domain/help/tour";
import { useMobileLayout } from "@/cala/features/mobile/device";
import { useWorkspace } from "@/cala/features/workspace/context";
import { navigation } from "@/cala/features/workspace/navigation";
import { useI18n } from "@/cala/lib/i18n";
import { CoveChart, Mark } from "@/cala/site/brand";
import { Cove } from "@/cala/site/cove";
import { PhoneFrame } from "@/cala/site/phone";
import { fill } from "@/cala/site/rich";
import { useTilt } from "@/cala/site/tilt";
import { Satellites, Scene, tabIcons, tabOf } from "./scenes";
import { words } from "./words";

const ui = {
  es: {
    label: "Guía de bienvenida de CALA",
    skip: "Saltar guía",
    back: "Atrás",
    next: "Continuar",
    end: "Entrar a CALA",
    step: "Paso {n} de {total}",
    where: { menu: "Menú", tabs: "Barra inferior", more: "Más" },
    language: "Switch to English",
    later: "Vuelve a esta guía cuando quieras desde «Asistente CALA».",
  },
  en: {
    label: "CALA welcome guide",
    skip: "Skip guide",
    back: "Back",
    next: "Continue",
    end: "Enter CALA",
    step: "Step {n} of {total}",
    where: { menu: "Menu", tabs: "Bottom bar", more: "More" },
    language: "Cambiar a español",
    later: "Come back to this guide anytime from «CALA Assistant».",
  },
};
const bottomTabs = ["inicio", "calendario", "inbox", "reservas"];

/** Words rise one after another; *asterisks* set italics. */
function Rise({ text }: { text: string }) {
  let italic = false;
  return text.split(" ").map((raw, i) => {
    if (raw.startsWith("*")) italic = true;
    const word = raw.replace(/\*/g, "");
    const current = italic;
    if (raw.endsWith("*")) italic = false;
    return (
      <span key={i}>
        <span className="tr-word" aria-hidden="true">
          <span style={{ "--i": i } as CSSProperties}>{current ? <em>{word}</em> : word}</span>
        </span>{" "}
      </span>
    );
  });
}

/** Where the assistant lives: the guide comes out of it and goes back into it. */
function assistantSpot() {
  const buttons = Array.from(document.querySelectorAll<HTMLElement>("[data-assistant]"));
  const button = buttons.find((el) => el.getClientRects().length > 0);
  const box = button?.getBoundingClientRect();
  return {
    button,
    x: box ? box.left + Math.min(20, box.width / 2) : window.innerWidth / 2,
    y: box ? box.top + box.height / 2 : 0,
  };
}

export default function Tour({
  firstRun,
  onFinish,
  onGo,
}: {
  firstRun: boolean;
  /** Closed, whatever the way: it was seen. */
  onFinish: () => void;
  onGo: (path: string) => void;
}) {
  const { data, can, notify } = useWorkspace();
  const { locale, setLocale, t: label } = useI18n();
  const touch = useMobileLayout();
  const t = ui[locale];
  const w = words[locale];
  const [list] = useState(() => chaptersFor(can));
  const [{ index, leaving }, setAt] = useState<{ index: number; leaving: ChapterId | null }>({
    index: 0,
    leaving: null,
  });
  const [round, setRound] = useState(0);
  const [closing, setClosing] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const tilt = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const chapter = list[index];
  const copy = chapter[locale];
  const last = index === list.length - 1;
  const property = data.properties.find((p) => p.id === data.currentPropertyId) ?? data.properties[0];
  const me = {
    name: data.currentUser.name.split(" ")[0] || "CALA",
    property:
      property?.name || data.organizations.find((o) => o.id === data.currentOrganizationId)?.name || "Casa Brisa",
  };
  const steps = firstStepsFor(can);
  const place = chapter.path ? navigation.find((n) => n.path === chapter.path) : undefined;
  useTilt(root, tilt);

  const go = useCallback(
    (next: number) => {
      if (next < 0 || next >= list.length) return;
      setAt(({ index: from }) => ({ index: next, leaving: list[from].id }));
      setRound(0);
    },
    [list],
  );
  const close = useCallback(
    (skipped = false) => {
      if (closing) return;
      const spot = assistantSpot();
      root.current?.style.setProperty("--cx", `${spot.x}px`);
      root.current?.style.setProperty("--cy", `${spot.y}px`);
      setClosing(true);
      if (skipped && firstRun) notify(t.later);
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      setTimeout(
        () => {
          onFinish();
          spot.button?.classList.add("tr-hint");
          setTimeout(() => spot.button?.classList.remove("tr-hint"), 3200);
        },
        still ? 0 : 760,
      );
    },
    [closing, firstRun, notify, onFinish, t.later],
  );

  // It opens from the assistant's button (the first time, from the sea).
  useLayoutEffect(() => {
    if (firstRun) return;
    const spot = assistantSpot();
    root.current?.style.setProperty("--cx", `${spot.x}px`);
    root.current?.style.setProperty("--cy", `${spot.y}px`);
  }, [firstRun]);
  // Nothing behind it can be reached or scrolled meanwhile.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const others = Array.from(document.body.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== root.current && !el.inert,
    );
    const overflow = document.documentElement.style.overflow;
    others.forEach((el) => (el.inert = true));
    document.documentElement.style.overflow = "hidden";
    return () => {
      others.forEach((el) => (el.inert = false));
      document.documentElement.style.overflow = overflow;
      back?.focus();
    };
  }, []);
  // Screen readers hear each new chapter.
  useEffect(() => heading.current?.focus({ preventScroll: true }), [index]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(true);
      else if (e.key === "ArrowRight" || (e.key === "Enter" && !(e.target as HTMLElement).closest("button"))) {
        if (!last) go(index + 1);
      } else if (e.key === "ArrowLeft") go(index - 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [close, go, index, last]);

  const scene = (id: ChapterId, key: string, state: string) => (
    <div key={key} className={`tr-layer ${id} ${state}`}>
      <Scene id={id} w={w} me={me} />
    </div>
  );
  return createPortal(
    <div
      ref={root}
      className={`tour ${closing ? "closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={t.label}
      data-no-translate=""
      data-moment={chapter.moment}
      data-chapter={chapter.id}
    >
      <div className="tr-sea" />
      <Cove moment={chapter.moment} beat={index} playing={!closing} shore="below" />
      <div className="tr-dusk" aria-hidden="true">
        {Array.from({ length: 16 }, (_, i) => (
          <i
            key={i}
            style={{
              left: `${(i * 37 + 11) % 97}%`,
              top: `${(i * 53 + 8) % 91}%`,
              animationDelay: `${(i * 0.67) % 4}s`,
            }}
          />
        ))}
      </div>

      <header className="tr-head">
        <span className="tr-logo" aria-hidden="true">
          <Mark />
          <b>CALA</b>
        </span>
        <span
          className="sr-only"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={list.length}
          aria-valuenow={index + 1}
          aria-valuetext={fill(t.step, { n: index + 1, total: list.length })}
        />
        <div className="tr-head-actions">
          <button
            type="button"
            className="tr-lang"
            aria-label={t.language}
            onClick={() => setLocale(locale === "es" ? "en" : "es")}
          >
            {locale === "es" ? "EN" : "ES"}
          </button>
          <button type="button" className="tr-skip" onClick={() => close(!last)}>
            <span>{t.skip}</span>
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      <div className="tr-body">
        <section className="tr-copy">
          <div className="tr-text" key={`${chapter.id}-${locale}`}>
            <p className="tr-eyebrow">{copy.eyebrow}</p>
            <h1 ref={heading} tabIndex={-1} aria-label={fill(copy.title, me).replace(/\*/g, "")}>
              <Rise text={fill(copy.title, me)} />
            </h1>
            <p className="tr-lead">{fill(copy.lead, me)}</p>
            {chapter.points.length > 0 && (
              <ul className="tr-points">
                {chapter.points.map((p, i) => (
                  <li key={p.en} style={{ "--i": i } as CSSProperties}>
                    <span
                      key={round}
                      className="tr-point"
                      style={{ "--at": `${p.at[0]}s`, "--for": `${(p.at[1] - p.at[0]).toFixed(1)}s` } as CSSProperties}
                    >
                      <i>
                        <Icon name={p.icon} size={17} />
                      </i>
                      <span>{(touch && p.touch ? p.touch : p)[locale]}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {chapter.id === "done" && (
              <div className="tr-first">
                {steps.map((s, i) => (
                  <button
                    key={s.path}
                    type="button"
                    style={{ "--i": i } as CSSProperties}
                    onClick={() => {
                      onGo(s.path);
                      close();
                    }}
                  >
                    <b>{i + 1}</b>
                    <span>
                      <strong>{s[locale][0]}</strong>
                      <small>{s[locale][1]}</small>
                    </span>
                    <Icon name="chevron-right" size={17} />
                  </button>
                ))}
              </div>
            )}
            {place && (
              <p className="tr-where">
                <Icon name={place.icon} size={15} />
                {!touch ? t.where.menu : bottomTabs.includes(place.path) ? t.where.tabs : t.where.more}
                <Icon name="chevron-right" size={12} />
                <b>{label(place.label)}</b>
              </p>
            )}
          </div>
          <footer className="tr-actions">
            {index > 0 && (
              <button type="button" className="tr-back" onClick={() => go(index - 1)}>
                {t.back}
              </button>
            )}
            <button type="button" className="tr-next" onClick={() => (last ? close() : go(index + 1))}>
              {/* Fills while the scene plays; nothing moves on until it is pressed. */}
              <i
                key={`${index}-${round}`}
                style={{ animationDuration: `${chapter.ms}ms` }}
                onAnimationEnd={() => chapter.points.length > 0 && setRound((r) => r + 1)}
              />
              <span>{last ? t.end : t.next}</span>
              <Icon name="chevron-right" size={17} />
            </button>
          </footer>
        </section>

        <div className="tr-stage" aria-hidden="true">
          <div className="tr-device" data-ripple="">
            <div className={`tr-mark ${index === 0 ? "" : "gone"}`}>
              <CoveChart />
            </div>
            <div className={`tr-phone ${index === 0 ? "wait" : ""} turn-${index % 2}`}>
              <div className="phone-tilt" ref={tilt}>
                <PhoneFrame
                  label={w.phone}
                  clock={chapter.hour.replace(/^0/, "")}
                  dark={chapter.id === "done" || chapter.id === "pocket"}
                >
                  <div className="tr-stack">
                    {leaving && round === 0 && scene(leaving, `out-${leaving}`, "leaving")}
                    {scene(chapter.id, `${chapter.id}-${round}`, round ? "again" : "entering")}
                  </div>
                  <div
                    className="tr-tabs"
                    data-off={tabOf[chapter.id] === undefined ? "" : undefined}
                    style={{ "--tab": tabOf[chapter.id] ?? 0 } as CSSProperties}
                  >
                    <i />
                    {tabIcons.map((icon, i) => (
                      <span key={icon} className={tabOf[chapter.id] === i ? "on" : ""}>
                        <Icon name={icon} />
                        {w.tabs[i]}
                      </span>
                    ))}
                  </div>
                </PhoneFrame>
              </div>
            </div>
          </div>
          <div className="tr-around" key={`${chapter.id}-${round}`}>
            <Satellites id={chapter.id} w={w} />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
