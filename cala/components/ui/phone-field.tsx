"use client";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DIAL } from "@/cala/domain/shared/dial-codes";
import { E164, formatCountry, formatPhone, formatPhoneSpaced, joinPhone, splitPhone } from "@/cala/domain/shared/input-format";
import { COUNTRY } from "@/cala/lib/field-formatter";
import "./phone-field.css";

/**
 * Phone with the calling code chosen from a menu with flags; only the number is
 * typed. Shared by the panel and the guests' page. Its value is one text, as
 * always: "+523221234567", "" or, when digits are missing, one that doesn't
 * pass for a phone (joinPhone).
 *
 * Until a code is chosen by hand it follows the country field of the same form.
 * The menu is a <dialog>: above any other window, also the panel's own. Phone:
 * sheet from the bottom that stays above the keyboard. Tablet and desktop: a
 * list beside the field, with bigger rows for fingers.
 */
const words = {
  es: { title: "Elige la lada", search: "Busca país o lada", often: "Más usadas", all: "Todos los países", none: "No encontramos ese país. Prueba con su nombre o su lada.", close: "Cerrar", button: "Lada" },
  en: { title: "Choose the country code", search: "Search country or code", often: "Most used", all: "All countries", none: "We couldn't find that country. Try its name or its code.", close: "Close", button: "Country code" },
};
const OFTEN = ["MX", "US", "CA", "ES", "CO", "AR", "CL", "PE", "BR", "FR", "DE", "GB"];
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function Flag({ iso }: { iso: string }) {
  return <img className="pf-flag" src={`/flags/${iso.toLowerCase()}.webp`} alt="" width="28" height="21" loading="lazy" decoding="async" />;
}

export function PhoneField({
  id,
  name,
  value,
  onChange,
  lang,
  fallback = "MX",
  spaced = false,
  required,
  disabled,
  invalid,
  describedBy,
}: {
  id: string;
  /** For forms read with FormData; without onChange, `value` is the initial one. */
  name?: string;
  value: string;
  onChange?: (value: string) => void;
  lang: "es" | "en";
  /** Country when neither the number nor the form say one. */
  fallback?: string;
  /** "+52 322 123 4567", for the numbers people read. */
  spaced?: boolean;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const read = (phone: string, iso: string) => {
    const { country, national } = splitPhone(phone);
    return { iso: country || iso, text: national, value: phone, from: value };
  };
  const [state, setState] = useState(() => read(value, fallback));
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** The code was chosen by hand or came with the number. */
  const own = useRef(/^\s*(\+|00)/.test(value));
  // Changed from outside (another record, a reset form).
  if (value !== state.from) setState(value === state.value ? { ...state, from: value } : read(value, state.iso));
  const w = words[lang];

  function put(iso: string, text: string) {
    const typed = text.trim();
    let next = { iso, text };
    // Pasted or filled in with its code: the flag changes by itself.
    if (/^(\+|00)/.test(typed) && E164.test(formatPhone(typed))) {
      const { country, national } = splitPhone(typed);
      if (country) {
        own.current = true;
        // +1 (and +7) are shared: the chosen flag stays when the code is the same.
        next = { iso: DIAL[country][0] === DIAL[iso][0] ? iso : country, text: national };
      }
    }
    const full = joinPhone(next.iso, next.text);
    const result = spaced ? formatPhoneSpaced(full) : full;
    setState({ ...next, value: result, from: value });
    if (result !== state.value) onChange?.(result);
  }

  const latest = useRef({ put, state });
  useLayoutEffect(() => {
    latest.current = { put, state };
  });
  useEffect(() => {
    const group = box.current?.closest("form, [data-fields]");
    if (!group) return;
    const follow = (field: Element | null) => {
      if (own.current || !(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return;
      const iso = formatCountry(field.value);
      const now = latest.current;
      if (DIAL[iso] && iso !== now.state.iso) now.put(iso, now.state.text);
    };
    const changed = (e: Event) => {
      if (e.target instanceof Element && e.target.matches(COUNTRY)) follow(e.target);
    };
    follow(group.querySelector(COUNTRY));
    group.addEventListener("change", changed);
    group.addEventListener("focusout", changed);
    return () => {
      group.removeEventListener("change", changed);
      group.removeEventListener("focusout", changed);
    };
  }, []);

  const code = DIAL[state.iso][0];
  const countryName = useMemo(() => new Intl.DisplayNames([lang], { type: "region" }).of(state.iso), [lang, state.iso]);
  return (
    <div className={invalid ? "pf bad" : "pf"} ref={box} translate="no">
      <button
        type="button"
        className="pf-code"
        ref={button}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${w.button}: ${countryName} +${code}`}
        onClick={() => setOpen(true)}
      >
        <Flag iso={state.iso} />
        <span>+{code}</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <input
        id={id}
        ref={input}
        className="pf-number"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        data-format="off"
        value={state.text}
        maxLength={24}
        required={required}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(e) => put(state.iso, e.target.value.replace(/[^\d+\s().-]/g, ""))}
        onBlur={() => {
          // Tidy up only what is a whole number: "3221234567" → "322 123 4567".
          const { country, national } = splitPhone(state.value);
          if (country && E164.test(formatPhone(state.value)) && national !== state.text) setState({ ...state, text: national });
        }}
      />
      {name ? <input type="hidden" name={name} value={state.value} /> : null}
      {open ? (
        <CodeMenu
          lang={lang}
          selected={state.iso}
          anchor={box}
          onClose={(iso) => {
            setOpen(false);
            if (iso) {
              own.current = true;
              put(iso, state.text);
            }
            // After choosing, on to the number; after closing, where they were.
            requestAnimationFrame(() => (iso ? input.current : button.current)?.focus());
          }}
        />
      ) : null}
    </div>
  );
}

function CodeMenu({ lang, selected, anchor, onClose }: { lang: "es" | "en"; selected: string; anchor: React.RefObject<HTMLDivElement | null>; onClose: (iso?: string) => void }) {
  const w = words[lang];
  const uid = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const countries = useMemo(() => {
    const here = new Intl.DisplayNames([lang], { type: "region" });
    const other = new Intl.DisplayNames([lang === "es" ? "en" : "es"], { type: "region" });
    return Object.keys(DIAL)
      .map((iso) => {
        const label = here.of(iso) ?? iso;
        return { iso, label, code: DIAL[iso][0], text: plain(`${label} ${other.of(iso) ?? ""}`) };
      })
      .sort((a, b) => a.label.localeCompare(b.label, lang));
  }, [lang]);
  const groups = useMemo(() => {
    const q = plain(query).trim();
    if (!q) {
      const often = [...new Set([selected, ...OFTEN])].map((iso) => countries.find((c) => c.iso === iso)!);
      return [
        { title: w.often, items: often },
        { title: w.all, items: countries },
      ];
    }
    const digits = q.replace(/^(\+|00)/, "").replace(/\s/g, "");
    if (/^\d+$/.test(digits)) {
      const exact = (c: { iso: string; code: string }) => (c.code === digits ? (OFTEN.includes(c.iso) ? 0 : 1) : 2);
      return [{ title: "", items: countries.filter((c) => c.code.startsWith(digits)).sort((a, b) => exact(a) - exact(b)) }];
    }
    // Names that start like the search go first, then those with a word that does.
    const rank = (c: { iso: string; text: string }) => (c.iso.toLowerCase() === q || c.text.startsWith(q) ? 0 : c.text.includes(` ${q}`) ? 1 : 2);
    return [{ title: "", items: countries.filter((c) => c.iso.toLowerCase() === q || c.text.includes(q)).sort((a, b) => rank(a) - rank(b)) }];
  }, [query, countries, selected, w]);
  const flat = groups.flatMap((g) => g.items);

  useLayoutEffect(() => {
    const el = dialog.current!;
    // With a finger the list comes first: the keyboard opens only to search.
    list.current?.setAttribute("autofocus", "");
    el.showModal();
    if (matchMedia("(hover: hover) and (pointer: fine)").matches) search.current?.focus();
    const place = () => {
      const view = window.visualViewport;
      const height = view?.height ?? innerHeight;
      const top = view?.offsetTop ?? 0;
      if (innerWidth < 640 || innerHeight < 480) {
        el.dataset.mode = "sheet";
        el.style.cssText = `bottom:${Math.max(0, innerHeight - height - top)}px;max-height:${Math.round(height * 0.88)}px`;
        return;
      }
      const at = anchor.current?.getBoundingClientRect();
      if (!at) return;
      const wide = Math.min(Math.max(at.width, 340), 420);
      const below = top + height - at.bottom - 18,
        above = at.top - top - 18;
      const up = below < 300 && above > below;
      el.dataset.mode = up ? "up" : "down";
      el.style.cssText =
        `left:${Math.max(12, Math.min(at.left, innerWidth - wide - 12))}px;width:${wide}px;` +
        (up ? `bottom:${innerHeight - at.top + 6}px;` : `top:${at.bottom + 6}px;`) +
        `max-height:${Math.min(440, Math.max(up ? above : below, 200))}px`;
    };
    place();
    const scrolled = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) place();
    };
    const view = window.visualViewport;
    addEventListener("resize", place);
    addEventListener("scroll", scrolled, true);
    view?.addEventListener("resize", place);
    view?.addEventListener("scroll", place);
    return () => {
      removeEventListener("resize", place);
      removeEventListener("scroll", scrolled, true);
      view?.removeEventListener("resize", place);
      view?.removeEventListener("scroll", place);
      el.close();
    };
  }, [anchor]);

  function move(to: number) {
    const next = Math.max(0, Math.min(flat.length - 1, to));
    setActive(next);
    document.getElementById(`${uid}-${next}`)?.scrollIntoView({ block: "nearest" });
  }
  let index = -1;
  return (
    <dialog
      ref={dialog}
      className="pf-menu"
      aria-label={w.title}
      onCancel={(e) => {
        // Esc and Android's back button close the menu, not the window behind.
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="pf-panel">
        <div className="pf-head">
          <strong>{w.title}</strong>
          <button type="button" className="pf-close" aria-label={w.close} onClick={() => onClose()}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="pf-search">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.8-3.8" />
          </svg>
          <input
            ref={search}
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${uid}-list`}
            aria-activedescendant={flat.length ? `${uid}-${active}` : undefined}
            aria-label={w.search}
            placeholder={w.search}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              if (list.current) list.current.scrollTop = 0;
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                move(active + (e.key === "ArrowDown" ? 1 : -1));
              } else if (e.key === "Enter") {
                e.preventDefault(); // Never sends the form behind.
                if (flat[active]) onClose(flat[active].iso);
              }
            }}
          />
        </div>
        <div className="pf-list" role="listbox" id={`${uid}-list`} aria-label={w.title} ref={list} tabIndex={-1}>
          {groups.map((g) =>
            g.items.length ? (
              <div role="group" aria-label={g.title || w.title} key={g.title}>
                {g.title ? <p aria-hidden="true">{g.title}</p> : null}
                {g.items.map((c) => {
                  const i = ++index;
                  return (
                    <div
                      key={c.iso}
                      id={`${uid}-${i}`}
                      role="option"
                      aria-selected={c.iso === selected}
                      className={i === active ? "pf-option active" : "pf-option"}
                      onPointerMove={(e) => e.pointerType === "mouse" && i !== active && setActive(i)}
                      onClick={() => onClose(c.iso)}
                    >
                      <Flag iso={c.iso} />
                      <span>{c.label}</span>
                      <b>+{c.code}</b>
                      {c.iso === selected ? (
                        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M5 12.5l4.5 4.5L19 7.5" />
                        </svg>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null,
          )}
          {flat.length ? null : <p className="pf-none">{w.none}</p>}
        </div>
      </div>
    </dialog>
  );
}
