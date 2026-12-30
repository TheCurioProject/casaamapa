"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/cala/features/workspace/context";
import {
  SectionTitle,
  Icon,
  Modal,
  Form,
  Empty,
} from "@/cala/components/ui/primitives";
import { money, shortDate } from "@/cala/lib/format";
import { addDays, nights } from "@/cala/domain/shared/dates";
import { parseMoney, moneyInput } from "@/cala/domain/shared/money";
import { useI18n } from "@/cala/lib/i18n";
import { useWheelPan } from "@/cala/lib/use-wheel-pan";
import type { InventoryType, RateDay } from "@/cala/domain/model";
import { seasonMark } from "@/cala/features/reservations/calendar-shared";
import { SeasonLegend } from "@/cala/features/reservations/season-legend";
import { BulkPriceDialog } from "./bulk-price";

/**
 * Tarifas y restricciones · endless grid of nights (Smoobu-style).
 * Every day is a column and every sellable space a row. Scrolling sideways
 * keeps going into the next month and back into the previous one; the header
 * follows the month in view. A tap on a price edits that night in place; a tap
 * on the space's name opens its rules (date-range restrictions) and settings
 * (base rate, capacity, name).
 */
type Cell = {
  amountMinor: number;
  minStay: number;
  maxStay: number;
  closed: boolean;
  cta: boolean;
  ctd: boolean;
  version: number;
  custom: boolean;
};

/** Months kept rendered while scrolling sideways (the farthest are dropped). */
const WINDOW_MONTHS = 5;
/** Hard limit while a price is being edited (nothing is dropped then). */
const WINDOW_MAX = 8;

const monthStart = (date: string) => date.slice(0, 8) + "01";
function shiftMonth(start: string, delta: number) {
  const [y, m] = start.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 10);
}
function daysOfMonth(start: string) {
  const [y, m] = start.split("-").map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}
type Column = {
  date: string;
  /** "30 dic": spelled once per column, not once per cell. */
  label: string;
  name: string;
  title?: string;
  className: string;
};
/** The columns of the months around `month`. */
function gridDays(
  month: string,
  span: { before: number; after: number },
  today: string,
  country: string | undefined,
  locale: string,
  tr: ReturnType<typeof useI18n>["t"],
) {
  // Formatters are slow to create and there are hundreds of cells: one each.
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
      ...options,
      timeZone: "UTC",
    });
  const weekday = format({ weekday: "short" });
  const monthShort = format({ month: "short" });
  const short = format({ day: "numeric", month: "short" });
  const out: Column[] = [];
  for (let i = -span.before; i <= span.after; i++)
    for (const date of daysOfMonth(shiftMonth(month, i))) {
      const noon = new Date(date + "T12:00:00Z");
      const dow = noon.getUTCDay();
      const first = date.endsWith("-01");
      const season = seasonMark(date, country, tr);
      const label = short.format(noon);
      out.push({
        date,
        label,
        // The 1st names its month, so the change is seen while scrolling.
        name: (first ? monthShort : weekday).format(noon).replace(".", ""),
        title:
          [first && `${weekday.format(noon)} ${label}`, season.label]
            .filter(Boolean)
            .join(" · ") || undefined,
        className: [
          season.className,
          dow === 0 || dow === 6 ? "weekend" : "",
          date === today ? "today" : "",
          date < today ? "past" : "",
          first ? "month-start" : "",
        ].join(" "),
      });
    }
  return out;
}

export function Rates() {
  const { data, command, can, notify } = useWorkspace();
  const { t: tr, locale } = useI18n();
  const property = data.properties.find((p) => p.id === data.currentPropertyId);
  const currency = property?.currency ?? "MXN";
  const country = property?.country;
  const types = data.inventoryTypes.filter(
    (t) => t.propertyId === data.currentPropertyId,
  );
  const plans = data.ratePlans.filter(
    (p) => p.propertyId === data.currentPropertyId,
  );
  const [plan, setPlan] = useState(plans[0]?.id ?? "");
  // Where the grid lands (`at` repeats a landing on the same month), the
  // months drawn around it and the month in view.
  const [landing, setLanding] = useState({ month: monthStart(data.today), at: 0 });
  const [span, setSpan] = useState({ before: 1, after: 1 });
  const [month, setMonth] = useState(landing.month);
  const [editing, setEditing] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, number>>({});
  const [rulesFor, setRulesFor] = useState<string | null>(null);
  const [newPlan, setNewPlan] = useState(false);
  const [bulk, setBulk] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const days = gridDays(landing.month, span, data.today, country, locale, tr);
  const whole = new Intl.NumberFormat(locale === "en" ? "en-US" : "es-MX", {
    maximumFractionDigits: 0,
  });
  const cents = new Intl.NumberFormat(locale === "en" ? "en-US" : "es-MX", {
    maximumFractionDigits: 2,
  });
  const compact = (minor: number) =>
    (minor % 100 ? cents : whole).format(minor / 100);
  const editable = can("rates.write");

  const index = useMemo(() => {
    const map = new Map<string, RateDay>();
    for (const d of data.rateDays)
      if (d.ratePlanId === plan) map.set(d.inventoryTypeId + "|" + d.date, d);
    return map;
  }, [data.rateDays, plan]);
  const cell = (type: InventoryType, date: string): Cell => {
    const d = index.get(type.id + "|" + date);
    const key = type.id + "|" + date;
    return {
      amountMinor:
        optimistic[key] ??
        (d && d.amountMinor > 0 ? d.amountMinor : type.baseRateMinor),
      minStay: d?.minStay ?? 1,
      maxStay: d?.maxStay ?? 730,
      closed: d?.closed ?? false,
      cta: d?.cta ?? false,
      ctd: d?.ctd ?? false,
      version: d?.version ?? 0,
      custom: Boolean(d && d.amountMinor > 0),
    };
  };

  const ready = types.length > 0 && Boolean(plan);
  useWheelPan(scroller, ".rates-cell, .rates-day", ready);

  function goTo(next: string) {
    setEditing(null);
    setSpan({ before: 1, after: 1 });
    setMonth(next);
    setLanding((l) => ({ month: next, at: l.at + 1 }));
  }

  // Land on today (or the 1st) when a month is chosen. Waits until the grid is
  // wider than its box (styles may load late); the window only grows once
  // landed, so the first position never pulls in extra months.
  const landed = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    landed.current = false;
    let done = false;
    let raf = 0;
    const land = () => {
      if (done || el.scrollWidth <= el.clientWidth + 1) return;
      done = true;
      const target =
        landing.month === monthStart(data.today) ? data.today : landing.month;
      const head = el.querySelector<HTMLElement>(`[data-date="${target}"]`);
      const name = el.querySelector<HTMLElement>(".rates-name");
      if (head)
        el.scrollLeft = Math.max(
          0,
          head.offsetLeft - (name?.offsetWidth ?? 0) - 8,
        );
      raf = requestAnimationFrame(() => {
        landed.current = true;
      });
    };
    land();
    const observer = new ResizeObserver(land);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [landing, data.today, ready]);

  // The day at the left edge and where it was, to keep it in place when months
  // are added before it or dropped.
  const keep = useRef<{ date: string; offset: number } | null>(null);
  function scrolled() {
    const el = scroller.current;
    if (!el || !landed.current || keep.current) return;
    const name = el.querySelector<HTMLElement>(".rates-name")?.offsetWidth ?? 0;
    const width = (el.scrollWidth - name) / days.length;
    if (!(width > 0)) return;
    const dayAt = (x: number) =>
      days[Math.max(0, Math.min(days.length - 1, Math.floor(x / width)))].date;
    setMonth(monthStart(dayAt(el.scrollLeft + (el.clientWidth - name) / 2)));

    const total = span.before + span.after + 1;
    const full = total >= WINDOW_MONTHS && !editing;
    if (total >= WINDOW_MAX && !full) return;
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft;
    const next =
      right < el.clientWidth * 0.75
        ? { before: span.before - (full ? 1 : 0), after: span.after + 1 }
        : el.scrollLeft < el.clientWidth * 0.5
          ? { before: span.before + 1, after: span.after - (full ? 1 : 0) }
          : null;
    if (!next) return;
    const date = dayAt(el.scrollLeft);
    const head = el.querySelector<HTMLElement>(`[data-date="${date}"]`);
    if (head) keep.current = { date, offset: head.offsetLeft - el.scrollLeft };
    setSpan(next);
  }
  useLayoutEffect(() => {
    const el = scroller.current;
    const k = keep.current;
    keep.current = null;
    if (!el || !k) return;
    const head = el.querySelector<HTMLElement>(`[data-date="${k.date}"]`);
    if (head) el.scrollLeft = head.offsetLeft - k.offset;
  }, [span]);

  async function saveNight(type: InventoryType, date: string, value: string) {
    const key = type.id + "|" + date;
    const current = cell(type, date);
    let amountMinor: number;
    try {
      amountMinor = parseMoney(value);
    } catch (e) {
      notify(e instanceof Error ? e.message : tr("Importe no válido"), "error");
      return;
    }
    if (amountMinor === current.amountMinor) return;
    setOptimistic((o) => ({ ...o, [key]: amountMinor }));
    try {
      await command({
        type: "rates.bulk",
        ratePlanId: plan,
        inventoryTypeId: type.id,
        arrival: date,
        departure: addDays(date, 1),
        amountMinor,
        minStay: current.minStay,
        maxStay: current.maxStay,
        closed: current.closed,
        cta: current.cta,
        ctd: current.ctd,
        expectedVersions: { [date]: current.version },
      });
    } catch {
      /* command() already explained the failure */
    } finally {
      setOptimistic((o) => {
        const next = { ...o };
        delete next[key];
        return next;
      });
    }
  }

  function begin(type: InventoryType, date: string) {
    if (!editable || date < data.today || !plan) return;
    setEditing(type.id + "|" + date);
  }

  const monthLabel = new Intl.DateTimeFormat(
    locale === "en" ? "en-US" : "es-MX",
    { month: "long", year: "numeric", timeZone: "UTC" },
  )
    .format(new Date(month + "T12:00:00Z"))
    .replace(/^./, (c) => c.toUpperCase());
  const rulesType = types.find((t) => t.id === rulesFor);

  return (
    <>
      <SectionTitle
        eyebrow={tr("PRECIO CORRECTO, CADA NOCHE")}
        title={tr("Tarifas y restricciones")}
        description={tr(
          "Pulsa un precio para cambiar esa noche. Pulsa el nombre de un alojamiento para sus reglas y ajustes.",
        )}
      >
        {editable && (
          <div className="rates-actions">
            <button className="button secondary" onClick={() => setNewPlan(true)}>
              <Icon name="plus" />
              {tr("Nuevo plan")}
            </button>
            {plan && types.length > 0 && (
              <button className="button primary" onClick={() => setBulk(true)}>
                <Icon name="rates" />
                {tr("Precio por lote")}
              </button>
            )}
          </div>
        )}
      </SectionTitle>
      <div className="panel rates-panel">
        <div className="rates-toolbar">
          <div className="rates-month" role="group" aria-label={tr("Mes")}>
            <button
              className="icon-button"
              aria-label={tr("Mes anterior")}
              onClick={() => goTo(shiftMonth(month, -1))}
            >
              <Icon name="chevron-left" />
            </button>
            <strong aria-live="polite">{monthLabel}</strong>
            <button
              className="icon-button"
              aria-label={tr("Mes siguiente")}
              onClick={() => goTo(shiftMonth(month, 1))}
            >
              <Icon name="chevron-right" />
            </button>
            {month !== monthStart(data.today) && (
              <button
                className="button secondary rates-today"
                onClick={() => goTo(monthStart(data.today))}
              >
                {tr("Hoy")}
              </button>
            )}
          </div>
          {plans.length > 1 && (
            <label className="rates-plan">
              <span className="sr-only">{tr("Plan de tarifas")}</span>
              <select value={plan} onChange={(e) => setPlan(e.target.value)}>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ul className="rates-legend" aria-label={tr("Leyenda")}>
            <li>
              <i className="flag closed" /> {tr("Cerrado")}
            </li>
            <li>
              <i className="flag cta" /> {tr("Sin llegadas")}
            </li>
            <li>
              <i className="flag ctd" /> {tr("Sin salidas")}
            </li>
            <li>
              <b className="flag-min">2n</b> {tr("Estancia mínima")}
            </li>
          </ul>
        </div>
        {!types.length || !plan ? (
          <Empty
            asset="empty-reservations"
            title={tr("Aún no hay tarifas que mostrar")}
            description={tr(
              "Crea un alojamiento en Inventario y un plan de tarifas para empezar.",
            )}
          />
        ) : (
          <div
            className="rates-scroller"
            ref={scroller}
            role="group"
            aria-label={tr("Tarifas y restricciones")}
            tabIndex={0}
            onScroll={scrolled}
          >
            <table className="rates-grid">
              <caption className="sr-only">
                {tr("Precio por noche en {currency}", { currency })}
              </caption>
              <thead>
                <tr>
                  <th className="rates-name rates-corner" scope="col">
                    <span>{tr("Alojamiento")}</span>
                    <small>{currency}</small>
                  </th>
                  {days.map((d) => (
                    <th
                      key={d.date}
                      scope="col"
                      data-date={d.date}
                      title={d.title}
                      className={"rates-day " + d.className}
                    >
                      <small data-no-translate>{d.name}</small>
                      <b>{Number(d.date.slice(8))}</b>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {types.map((type) => {
                  const unitCount = data.units.filter(
                    (u) => u.inventoryTypeId === type.id && u.active,
                  ).length;
                  return (
                    <tr key={type.id}>
                      <th scope="row" className="rates-name">
                        <button
                          type="button"
                          onClick={() => setRulesFor(type.id)}
                          aria-label={tr("Reglas y ajustes de {name}", {
                            name: type.name,
                          })}
                        >
                          <span>
                            <strong>{type.name}</strong>
                            <small>
                              {tr("Base {amount}", {
                                amount: money(type.baseRateMinor, currency),
                              })}
                              {unitCount > 1 ? ` · ${unitCount} u.` : ""}
                            </small>
                          </span>
                          <Icon name="settings" size={15} />
                        </button>
                      </th>
                      {days.map(({ date, label, className }) => {
                        const c = cell(type, date);
                        const key = type.id + "|" + date;
                        const past = date < data.today;
                        return (
                          <td
                            key={date}
                            className={[
                              "rates-cell",
                              className,
                              c.closed ? "is-closed" : "",
                              c.custom ? "is-custom" : "",
                              key in optimistic ? "is-saving" : "",
                            ].join(" ")}
                          >
                            {editing === key ? (
                              <NightInput
                                label={tr("Precio de {name} el {date}", {
                                  name: type.name,
                                  date: label,
                                })}
                                initial={moneyInput(c.amountMinor).replace(
                                  /\.00$/,
                                  "",
                                )}
                                onDone={(value, step) => {
                                  setEditing(null);
                                  if (value !== null)
                                    void saveNight(type, date, value);
                                  const next = addDays(date, step);
                                  if (step && days.some((d) => d.date === next))
                                    begin(type, next);
                                }}
                              />
                            ) : (
                              <button
                                type="button"
                                className="rates-price"
                                disabled={past || !editable}
                                onClick={() => begin(type, date)}
                                title={
                                  past
                                    ? undefined
                                    : tr("Cambiar precio del {date}", {
                                        date: label,
                                      })
                                }
                              >
                                {compact(c.amountMinor)}
                              </button>
                            )}
                            {(c.minStay > 1 || c.closed || c.cta || c.ctd) && (
                              <span className="rates-flags" aria-hidden="true">
                                {c.closed && <i className="flag closed" />}
                                {c.cta && <i className="flag cta" />}
                                {c.ctd && <i className="flag ctd" />}
                                {c.minStay > 1 && (
                                  <b className="flag-min">{c.minStay}n</b>
                                )}
                              </span>
                            )}
                            {(c.closed || c.cta || c.ctd || c.minStay > 1) && (
                              <span className="sr-only">
                                {[
                                  c.closed && tr("Cerrado"),
                                  c.cta && tr("Sin llegadas"),
                                  c.ctd && tr("Sin salidas"),
                                  c.minStay > 1 &&
                                    tr("mínimo {n} noches", { n: c.minStay }),
                                ]
                                  .filter(Boolean)
                                  .join(", ")}
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <SeasonLegend start={month} end={shiftMonth(month, 1)} country={country} />
        <p className="rates-hint">
          <Icon name="info" size={14} />
          {tr(
            "La rueda del ratón recorre los días sin fin. Enter guarda · Esc cancela · Tab pasa al día siguiente. Los días pasados no se editan.",
          )}
        </p>
      </div>
      {rulesType && (
        <RulesDialog
          type={rulesType}
          plan={plan}
          currency={currency}
          cell={cell}
          onClose={() => setRulesFor(null)}
        />
      )}
      {bulk && (
        <BulkPriceDialog
          types={types}
          plan={plan}
          planName={plans.length > 1 ? (plans.find((p) => p.id === plan)?.name ?? "") : ""}
          month={month}
          currency={currency}
          cell={cell}
          onClose={() => setBulk(false)}
        />
      )}
      {newPlan && (
        <Modal
          title={tr("Nuevo plan de tarifas")}
          onClose={() => setNewPlan(false)}
        >
          <Form
            fields={[
              {
                name: "name",
                label: tr("Nombre"),
                value: tr("Tarifa no reembolsable"),
              },
            ]}
            onSubmit={async (v) => {
              const r = await command({ type: "ratePlan.create", ...v });
              setPlan(r.id);
              setNewPlan(false);
            }}
          />
        </Modal>
      )}
    </>
  );
}

/**
 * The price being typed. Keeps its own text so a keystroke never redraws the
 * grid, and finishes once: Enter or leaving saves, Esc cancels (null), Tab
 * saves and moves a night forward or back (`step`).
 */
function NightInput({
  label,
  initial,
  onDone,
}: {
  label: string;
  initial: string;
  onDone: (value: string | null, step: number) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const finished = useRef(false);
  const finish = (value: string | null, step = 0) => {
    if (finished.current) return;
    finished.current = true;
    onDone(value, step);
  };
  return (
    <input
      className="rates-input"
      autoFocus
      inputMode="decimal"
      aria-label={label}
      value={draft}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(draft);
        if (e.key === "Escape") finish(null);
        if (e.key === "Tab") {
          e.preventDefault();
          finish(draft, e.shiftKey ? -1 : 1);
        }
      }}
    />
  );
}

function RulesDialog({
  type,
  plan,
  currency,
  cell,
  onClose,
}: {
  type: InventoryType;
  plan: string;
  currency: string;
  cell: (type: InventoryType, date: string) => Cell;
  onClose: () => void;
}) {
  const { data, command, can } = useWorkspace();
  const { t: tr } = useI18n();
  const [tab, setTab] = useState<"rules" | "settings">("rules");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [from, setFrom] = useState(data.today);
  const [to, setTo] = useState(addDays(data.today, 6));
  const [price, setPrice] = useState("");
  const [minStay, setMinStay] = useState(1);
  const [maxStay, setMaxStay] = useState(730);
  const [closed, setClosed] = useState(false);
  const [cta, setCta] = useState(false);
  const [ctd, setCtd] = useState(false);
  const range = to >= from ? nights(from, addDays(to, 1)) : [];
  const upcoming = useMemo(() => {
    // Upcoming nights that carry a restriction, collapsed into runs.
    const out: { from: string; to: string; label: string }[] = [];
    for (let i = 0; i < 120; i++) {
      const date = addDays(data.today, i);
      const c = cell(type, date);
      const label = [
        c.closed && tr("Cerrado"),
        c.cta && tr("Sin llegadas"),
        c.ctd && tr("Sin salidas"),
        c.minStay > 1 && tr("mín. {n} noches", { n: c.minStay }),
      ]
        .filter(Boolean)
        .join(" · ");
      if (!label) continue;
      const last = out[out.length - 1];
      if (last && last.label === label && addDays(last.to, 1) === date)
        last.to = date;
      else out.push({ from: date, to: date, label });
    }
    return out.slice(0, 8);
  }, [cell, type, data.today, tr]);

  async function applyRules(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (!range.length) {
      setError(tr("La fecha final debe ser igual o posterior a la inicial."));
      return;
    }
    if (maxStay < minStay) {
      setError(tr("El máximo debe ser mayor o igual al mínimo."));
      return;
    }
    let fixed: number | null = null;
    if (price.trim()) {
      try {
        fixed = parseMoney(price);
      } catch (e) {
        setError(e instanceof Error ? e.message : tr("Importe no válido"));
        return;
      }
    }
    // rates.bulk writes one amount per call: keep each night's own price by
    // sending one call per run of equal prices when no new price is given.
    const runs: { start: string; end: string; amount: number }[] = [];
    for (const date of range) {
      const amount = fixed ?? cell(type, date).amountMinor;
      const last = runs[runs.length - 1];
      if (last && last.amount === amount && addDays(last.end, 1) === date)
        last.end = date;
      else runs.push({ start: date, end: date, amount });
    }
    setBusy(true);
    try {
      for (const run of runs) {
        const runNights = nights(run.start, addDays(run.end, 1));
        await command({
          type: "rates.bulk",
          ratePlanId: plan,
          inventoryTypeId: type.id,
          arrival: run.start,
          departure: addDays(run.end, 1),
          amountMinor: run.amount,
          minStay,
          maxStay,
          closed,
          cta,
          ctd,
          expectedVersions: Object.fromEntries(
            runNights.map((d) => [d, cell(type, d).version]),
          ),
        });
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={type.name} onClose={onClose} wide>
      <div className="tabs rates-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={tab === "rules"}
          className={tab === "rules" ? "active" : ""}
          onClick={() => setTab("rules")}
        >
          {tr("Reglas por fechas")}
        </button>
        <button
          role="tab"
          aria-selected={tab === "settings"}
          className={tab === "settings" ? "active" : ""}
          onClick={() => setTab("settings")}
        >
          {tr("Ajustes del alojamiento")}
        </button>
      </div>
      {tab === "rules" ? (
        <>
          {upcoming.length > 0 && (
            <div className="rates-upcoming">
              <span className="eyebrow">{tr("RESTRICCIONES PRÓXIMAS")}</span>
              <ul>
                {upcoming.map((r) => (
                  <li key={r.from}>
                    <strong>
                      {r.from === r.to
                        ? shortDate(r.from)
                        : `${shortDate(r.from)} – ${shortDate(r.to)}`}
                    </strong>
                    <span>{r.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <form onSubmit={applyRules}>
            <div className="form-grid">
              <label className="field">
                <span>{tr("Desde")}</span>
                <input
                  type="date"
                  value={from}
                  min={data.today}
                  required
                  onChange={(e) => e.target.value && setFrom(e.target.value)}
                />
              </label>
              <label className="field">
                <span>{tr("Hasta (incluido)")}</span>
                <input
                  type="date"
                  value={to}
                  min={from}
                  required
                  onChange={(e) => e.target.value && setTo(e.target.value)}
                />
              </label>
              <label className="field">
                <span>{tr("Precio por noche ({currency})", { currency })}</span>
                <input
                  inputMode="decimal"
                  value={price}
                  placeholder={tr("Mantener precios actuales")}
                  onChange={(e) => setPrice(e.target.value)}
                />
                <small>
                  {tr("Déjalo vacío para cambiar solo las reglas.")}
                </small>
              </label>
              <label className="field">
                <span>{tr("Noches")}</span>
                <input readOnly value={range.length} tabIndex={-1} />
              </label>
              <label className="field">
                <span>{tr("Mínimo de noches")}</span>
                <input
                  type="number"
                  min={1}
                  max={730}
                  value={minStay}
                  onChange={(e) => setMinStay(Number(e.target.value) || 1)}
                />
              </label>
              <label className="field">
                <span>{tr("Máximo de noches")}</span>
                <input
                  type="number"
                  min={1}
                  max={730}
                  value={maxStay}
                  onChange={(e) => setMaxStay(Number(e.target.value) || 1)}
                />
              </label>
              <label className="field checkbox">
                <span>{tr("Cerrar venta")}</span>
                <input
                  type="checkbox"
                  checked={closed}
                  onChange={(e) => setClosed(e.target.checked)}
                />
              </label>
              <label className="field checkbox">
                <span>{tr("Cerrar llegadas")}</span>
                <input
                  type="checkbox"
                  checked={cta}
                  onChange={(e) => setCta(e.target.checked)}
                />
              </label>
              <label className="field checkbox">
                <span>{tr("Cerrar salidas")}</span>
                <input
                  type="checkbox"
                  checked={ctd}
                  onChange={(e) => setCtd(e.target.checked)}
                />
              </label>
            </div>
            {error && (
              <div className="notice error" role="alert">
                {error}
              </div>
            )}
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                onClick={onClose}
                disabled={busy}
              >
                {tr("Cancelar")}
              </button>
              <button className="button primary" disabled={busy}>
                {busy
                  ? tr("Guardando…")
                  : tr("Aplicar a {count} noches", { count: range.length })}
              </button>
            </div>
          </form>
        </>
      ) : can("inventory.write") ? (
        <Form
          key={type.id + type.baseRateMinor + type.maxOccupancy + type.name}
          fields={[
            { name: "name", label: tr("Nombre"), value: type.name },
            {
              name: "baseRateMinor",
              label: tr("Tarifa base por noche"),
              type: "money",
              value: type.baseRateMinor,
              help: tr("Se usa en las noches sin precio propio."),
            },
            {
              name: "maxOccupancy",
              label: tr("Huéspedes máximos"),
              type: "number",
              min: 1,
              max: 100,
              value: type.maxOccupancy,
            },
            {
              name: "active",
              label: tr("Disponible para la venta"),
              type: "checkbox",
              value: type.active,
            },
          ]}
          onCancel={onClose}
          onSubmit={async (v) => {
            await command({
              type: "inventory.update",
              id: type.id,
              name: v.name,
              baseRateMinor: v.baseRateMinor,
              maxOccupancy: v.maxOccupancy,
              active: v.active,
            });
            onClose();
          }}
        />
      ) : (
        <p className="muted">
          {tr(
            "Tu rol permite cambiar tarifas, no los ajustes del alojamiento.",
          )}
        </p>
      )}
    </Modal>
  );
}
