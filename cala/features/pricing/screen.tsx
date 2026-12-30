"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "@/cala/components/ui/panel-link";
import { Empty, Modal, SectionTitle } from "@/cala/components/ui/primitives";
import { api, useWorkspace } from "@/cala/features/workspace/context";
import { useI18n } from "@/cala/lib/i18n";
import { money, uiLocale } from "@/cala/lib/format";
import { moneyInput, parseMoney } from "@/cala/domain/shared/money";
import { addDays } from "@/cala/domain/shared/dates";
import { seasonsBetween, type Season } from "@/cala/domain/calendar/seasons";
import {
  defaultRule,
  delta,
  effectiveLimits,
  forecast,
  suggestPrices,
  yearOverYear,
  type Metrics,
  type PricingRule,
  type PricingStyle,
  type Reason,
  type Suggestion,
} from "@/cala/domain/analytics/intelligence";

/**
 * Precios inteligentes (CALA Intelligence): suggestions the hotel chooses
 * and applies, the forecast of the next weeks and this year against the last.
 * Everything is computed here, in the browser, from the panel's own data; the
 * server only keeps the limits of each room type and applies chosen prices.
 */
type View = { allowed: boolean; today: string; rules: PricingRule[] };
type Tab = "suggest" | "forecast" | "yoy";
const STYLES: [PricingStyle, string, string][] = [
  ["conservative", "Prudente", "Cambios pequeños, solo cuando la señal es clara."],
  ["balanced", "Equilibrado", "Lo recomendado para la mayoría de los hoteles."],
  ["dynamic", "Dinámico", "Sube y baja más rápido según la demanda."],
];
const STEPS = [500, 1000, 1500, 2000, 3000, 5000];
const ROUNDINGS = [1, 100, 500, 1000, 5000, 10000];
const HORIZONS = [30, 60, 90, 180];

const toMinor = (value: string) => {
  try {
    return parseMoney(value);
  } catch {
    return null;
  }
};
/** Estimates in whole units of the currency: cents would pretend a precision they do not have. */
const estimate = (minor: number, currency: string) => money(Math.round(minor / 100) * 100, currency);
const percent = (n: number | null, digits = 0) => (n === null ? "—" : `${(n * 100).toFixed(digits)}%`);
const signed = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n * 100))}%`);
const dayLabel = (date: string) =>
  new Intl.DateTimeFormat(uiLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
const monthLabel = (month: number) => new Intl.DateTimeFormat(uiLocale(), { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2020, month - 1, 15)));
const range = (start: string, endExclusive: string) => {
  const f = new Intl.DateTimeFormat(uiLocale(), { day: "numeric", month: "short", timeZone: "UTC" });
  return `${f.format(new Date(`${start}T12:00:00Z`))} – ${f.format(new Date(`${addDays(endExclusive, -1)}T12:00:00Z`))}`;
};

export function Pricing() {
  const { data } = useWorkspace();
  return <PropertyPricing key={data.currentPropertyId} />;
}

function PropertyPricing() {
  const { data, can, notify, refresh } = useWorkspace();
  const { t } = useI18n();
  const propertyId = data.currentPropertyId;
  const property = data.properties.find((p) => p.id === propertyId);
  const currency = property?.currency ?? "MXN";
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState("");
  const [tab, setTab] = useState<Tab>("suggest");
  const plans = data.ratePlans.filter((p) => p.propertyId === propertyId && p.active !== false);
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const types = data.inventoryTypes.filter((x) => x.propertyId === propertyId && x.active !== false);
  const [typeId, setTypeId] = useState("");
  const [horizon, setHorizon] = useState(60);
  const [limits, setLimits] = useState(false);
  const editable = can("rates.write");
  const seeMoney = can("finance.read");

  const load = useCallback(
    () =>
      api<View>(`/api/precios?propertyId=${propertyId}`).then(
        (next) => {
          setView(next);
          setFailed("");
        },
        (error) => setFailed(error instanceof Error ? error.message : t("No pudimos cargar tus precios.")),
      ),
    [propertyId, t],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const today = view?.today ?? data.today;
  const rules = useMemo(() => view?.rules ?? [], [view]);
  const suggestions = useMemo(
    () => (view && planId ? suggestPrices(data, { propertyId, ratePlanId: planId, today, days: horizon, rules }).filter((s) => !typeId || s.inventoryTypeId === typeId) : []),
    [data, propertyId, planId, today, horizon, rules, typeId, view],
  );

  const header = (
    <SectionTitle eyebrow={t("DECIDE CON DATOS")} title={t("Precios inteligentes")} description={t("Sugerencias de precio que tú eliges, pronóstico de ocupación y comparación con el año pasado.")}>
      {editable && view ? (
        <button type="button" className="button secondary" onClick={() => setLimits(true)}>
          {t("Límites de precio")}
        </button>
      ) : null}
    </SectionTitle>
  );
  if (!property) return null;
  if (failed)
    return (
      <>
        {header}
        <div className="notice error" role="alert">
          {failed}
        </div>
      </>
    );
  if (!view)
    return (
      <>
        {header}
        <div className="booking-admin-skel" aria-busy="true" />
      </>
    );

  return (
    <div className="pricing">
      {header}
      {data.analyticsComplete === false ? (
        <div className="notice warning" role="status">
          {t("La lectura del workspace puede estar incompleta: los cálculos pueden quedarse cortos.")}
        </div>
      ) : null}
      <div className="pricing-filters">
        {plans.length > 1 ? (
          <label className="field">
            <span>{t("Tarifa")}</span>
            <select value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {types.length > 1 ? (
          <label className="field">
            <span>{t("Tipo de habitación")}</span>
            <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
              <option value="">{t("Todos")}</option>
              {types.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {tab === "suggest" ? (
          <label className="field">
            <span>{t("Próximos")}</span>
            <select value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
              {HORIZONS.map((h) => (
                <option key={h} value={h}>
                  {t("{count} días", { count: h })}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      <div className="segmented-control pricing-tabs" role="tablist" aria-label={t("Secciones")}>
        {(
          [
            ["suggest", "Sugerencias"],
            ["forecast", "Pronóstico"],
            ["yoy", "Año contra año"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>
            {t(label)}
          </button>
        ))}
      </div>

      {!planId ? (
        <Empty asset="rates" title={t("Primero crea una tarifa")} description={t("Las sugerencias se calculan sobre los precios de una tarifa.")}>
          <Link className="button primary" href="/admin/tarifas/">
            {t("Ir a tarifas")}
          </Link>
        </Empty>
      ) : tab === "suggest" ? (
        <Suggestions
          key={`${planId}:${typeId}:${horizon}`}
          suggestions={suggestions}
          today={today}
          horizon={horizon}
          country={property.country}
          currency={currency}
          editable={editable}
          typeName={(id) => types.find((x) => x.id === id)?.name ?? ""}
          showType={types.length > 1 && !typeId}
          apply={async (chosen) => {
            try {
              const { applied } = await api<{ applied: number }>("/api/precios", {
                method: "POST",
                body: JSON.stringify({
                  action: "apply",
                  propertyId,
                  ratePlanId: planId,
                  nights: chosen.map((s) => ({ inventoryTypeId: s.inventoryTypeId, date: s.date, amountMinor: s.suggestedMinor, version: s.version })),
                }),
              });
              notify(t("{count} precios aplicados", { count: applied }));
              await refresh();
              return true;
            } catch (error) {
              notify(error instanceof Error ? error.message : t("No pudimos guardar. Inténtalo de nuevo."), "error");
              if ((error as { code?: string })?.code === "VERSION_CONFLICT") await refresh();
              return false;
            }
          }}
        />
      ) : tab === "forecast" ? (
        <Forecast propertyId={propertyId} planId={planId} today={today} typeId={typeId} currency={currency} seeMoney={seeMoney} />
      ) : (
        <YearOverYear propertyId={propertyId} today={today} typeId={typeId} currency={currency} seeMoney={seeMoney} />
      )}

      {limits ? (
        <Modal title={t("Límites de precio")} onClose={() => setLimits(false)}>
          <LimitsForm
            types={types}
            rules={rules}
            currency={currency}
            initial={typeId || types[0]?.id || ""}
            save={async (value) => {
              try {
                setView(await api<View>("/api/precios", { method: "POST", body: JSON.stringify({ action: "rules.save", propertyId, ...value }) }));
                notify(t("Límites guardados"));
                return true;
              } catch (error) {
                notify(error instanceof Error ? error.message : t("No pudimos guardar. Inténtalo de nuevo."), "error");
                if ((error as { code?: string })?.code === "VERSION_CONFLICT") void load();
                return false;
              }
            }}
          />
        </Modal>
      ) : null}
    </div>
  );
}

// ---- Suggestions ------------------------------------------------------------------------------

function ReasonText({ reason, currency }: { reason: Reason; currency: string }) {
  const { t } = useI18n();
  const values = Object.fromEntries(Object.entries(reason.values ?? {}).map(([k, v]) => [k, k.endsWith("Minor") && typeof v === "number" ? money(v, currency) : k === "season" ? t(String(v)) : v]));
  return <>{t(reason.text, values)}</>;
}

const keyOf = (s: Suggestion) => `${s.inventoryTypeId}|${s.date}`;

function Suggestions({
  suggestions,
  today,
  horizon,
  country,
  currency,
  editable,
  typeName,
  showType,
  apply,
}: {
  suggestions: Suggestion[];
  today: string;
  horizon: number;
  country: string;
  currency: string;
  editable: boolean;
  typeName: (id: string) => string;
  showType: boolean;
  apply: (chosen: Suggestion[]) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const chosen = suggestions.filter((s) => picked.has(keyOf(s)));
  const ups = suggestions.filter((s) => s.changeBps > 0).length;
  const downs = suggestions.length - ups;
  const toggle = (key: string, on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const pickAll = (list: Suggestion[]) => setPicked(new Set(list.map(keyOf)));

  const seasons = seasonsBetween(today, addDays(today, horizon), country);
  const raises = (s: Season) => suggestions.filter((x) => x.changeBps > 0 && x.date >= s.start && x.date <= s.end);
  const strip = seasons.length ? (
    <section className="pricing-seasons" aria-label={t("Próximas temporadas altas")}>
      <strong>{t("Próximas temporadas altas")}</strong>
      <ul>
        {seasons.map((s) => {
          const list = raises(s);
          const body = (
            <>
              <b>{t(s.name)}</b>
              <span>{range(s.start, addDays(s.end, 1))}</span>
              <small>{list.length ? t("{count} noches por subir", { count: list.length }) : t("Sin subidas pendientes")}</small>
            </>
          );
          return (
            <li key={s.start}>
              {editable && list.length ? (
                <button type="button" aria-label={t("Elegir subidas de {season}", { season: t(s.name) })} aria-pressed={list.every((x) => picked.has(keyOf(x)))} onClick={() => pickAll(list)}>
                  {body}
                </button>
              ) : (
                <div>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;

  if (!suggestions.length)
    return (
      <section className="pricing-suggest">
      {strip}
      <Empty
        asset="success-circle"
        title={t("Tus precios se ven bien")}
        description={t("Por ahora no hay noches que convenga mover. CALA vuelve a revisar cada vez que entra una reserva o cambias un precio.")}
      />
      </section>
    );

  return (
    <section className="pricing-suggest" aria-label={t("Sugerencias")}>
      {strip}
      <div className="pricing-summary">
        <p>
          <strong>{t("{count} sugerencias", { count: suggestions.length })}</strong>
          <span className="pricing-chip up">{t("{count} para subir", { count: ups })}</span>
          <span className="pricing-chip down">{t("{count} para bajar", { count: downs })}</span>
        </p>
        {editable ? (
          <div className="pricing-quick">
            <button type="button" className="button ghost" onClick={() => pickAll(suggestions)}>
              {t("Elegir todas")}
            </button>
            <button type="button" className="button ghost" onClick={() => pickAll(suggestions.filter((s) => s.changeBps > 0))}>
              {t("Solo subidas")}
            </button>
            {suggestions.some((s) => s.season && s.changeBps > 0) ? (
              <button type="button" className="button ghost" onClick={() => pickAll(suggestions.filter((s) => s.season && s.changeBps > 0))}>
                {t("Solo temporada alta")}
              </button>
            ) : null}
            {picked.size ? (
              <button type="button" className="button ghost" onClick={() => setPicked(new Set())}>
                {t("Quitar selección")}
              </button>
            ) : null}
          </div>
        ) : (
          <p className="pricing-note">{t("Tu rol puede ver las sugerencias, pero no cambiar precios.")}</p>
        )}
      </div>

      <ul className="pricing-list">
        {suggestions.map((s) => {
          const key = keyOf(s);
          const up = s.changeBps > 0;
          const fill = Math.round((s.sold / s.capacity) * 100);
          return (
            <li key={key} className={`pricing-card${s.season ? " is-season" : ""}${picked.has(key) ? " picked" : ""}`}>
              <label className="pricing-card-main">
                {editable ? <input type="checkbox" checked={picked.has(key)} onChange={(e) => toggle(key, e.target.checked)} aria-label={t("Elegir {date}", { date: dayLabel(s.date) })} /> : null}
                <span className="pricing-date">
                  <strong>{dayLabel(s.date)}</strong>
                  {showType ? <small>{typeName(s.inventoryTypeId)}</small> : null}
                  {s.season ? <small className="pricing-season">{t(s.season)}</small> : null}
                </span>
                <span className="pricing-fill" title={t("{sold} de {capacity} vendidas", { sold: s.sold, capacity: s.capacity })}>
                  <span className="pricing-bar" aria-hidden="true">
                    <span style={{ width: `${fill}%` }} />
                  </span>
                  <small>{t("{sold}/{capacity} vendidas", { sold: s.sold, capacity: s.capacity })}</small>
                </span>
                <span className="pricing-price">
                  <s>{money(s.currentMinor, currency)}</s>
                  <strong>{money(s.suggestedMinor, currency)}</strong>
                  <span className={`pricing-chip ${up ? "up" : "down"}`}>
                    <span aria-hidden="true">{up ? "↑" : "↓"}</span> {signed(s.changeBps / 10000)}
                  </span>
                </span>
              </label>
              <details className="pricing-why">
                <summary>
                  {t("Por qué")}
                  <span className={`pricing-confidence ${s.confidence}`}>{t(s.confidence === "high" ? "Confianza alta" : s.confidence === "medium" ? "Confianza media" : "Confianza baja")}</span>
                </summary>
                <ul>
                  {s.reasons.map((r, i) => (
                    <li key={i}>
                      <ReasonText reason={r} currency={currency} />
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>

      {editable ? (
        <div className={`pricing-applybar${chosen.length ? " show" : ""}`} aria-live="polite">
          <span>{chosen.length ? t("{count} noches elegidas", { count: chosen.length }) : t("Elige las noches que quieras cambiar")}</span>
          <button
            type="button"
            className="button primary"
            disabled={!chosen.length || busy}
            onClick={async () => {
              setBusy(true);
              const ok = await apply(chosen);
              setBusy(false);
              if (ok) setPicked(new Set());
            }}
          >
            {busy ? t("Aplicando…") : t("Aplicar precios")}
          </button>
        </div>
      ) : null}
      <p className="pricing-note">{t("Solo cambia el precio: la estancia mínima, los cierres y las demás restricciones de cada noche se quedan como están.")}</p>
    </section>
  );
}

// ---- Forecast ---------------------------------------------------------------------------------

function Forecast({ propertyId, planId, today, typeId, currency, seeMoney }: { propertyId: string; planId: string; today: string; typeId: string; currency: string; seeMoney: boolean }) {
  const { data } = useWorkspace();
  const { t } = useI18n();
  const result = useMemo(() => {
    const scoped = typeId ? { ...data, inventoryTypes: data.inventoryTypes.filter((x) => x.id === typeId) } : data;
    return forecast(scoped, { propertyId, ratePlanId: planId, today, weeks: 13 });
  }, [data, propertyId, planId, today, typeId]);
  const total = result.weeks.reduce(
    (a, w) => ({ capacity: a.capacity + w.capacity, sold: a.sold + w.soldNights, expected: a.expected + w.expectedNights, revenue: a.revenue + w.expectedRevenueMinor, soldRevenue: a.soldRevenue + w.soldRevenueMinor }),
    { capacity: 0, sold: 0, expected: 0, revenue: 0, soldRevenue: 0 },
  );
  return (
    <section className="pricing-forecast" aria-label={t("Pronóstico")}>
      <div className="pricing-kpis">
        <div>
          <small>{t("Ocupación reservada")}</small>
          <strong>{percent(total.capacity ? total.sold / total.capacity : null)}</strong>
          <span>{t("próximas 13 semanas")}</span>
        </div>
        <div>
          <small>{t("Ocupación esperada")}</small>
          <strong>{percent(total.capacity ? total.expected / total.capacity : null)}</strong>
          <span>{t("si sigue tu ritmo")}</span>
        </div>
        {seeMoney ? (
          <div>
            <small>{t("Ingresos esperados")}</small>
            <strong>{estimate(total.revenue, currency)}</strong>
            <span>{t("{amount} ya reservados", { amount: money(total.soldRevenue, currency) })}</span>
          </div>
        ) : null}
      </div>
      <p className="pricing-note">
        {result.ownCurve
          ? t("Calculado con tu propia curva de reservas ({nights} noches del último año) y los precios actuales.", { nights: result.historyNights })
          : t("Aún tienes poco historial: CALA usa una curva típica de hoteles pequeños y la ajusta conforme recibes reservas.")}
      </p>
      <ul className="pricing-weeks">
        {result.weeks.map((w) => {
          const sold = w.capacity ? w.soldNights / w.capacity : 0;
          const expected = w.capacity ? w.expectedNights / w.capacity : 0;
          return (
            <li key={w.start}>
              <span className="pricing-week-label">{range(w.start, w.end)}</span>
              <span className="pricing-week-bar" role="img" aria-label={t("{sold} reservada, {expected} esperada", { sold: percent(sold), expected: percent(expected) })}>
                <span className="sold" style={{ width: `${sold * 100}%` }} />
                <span className="more" style={{ width: `${Math.max(0, expected - sold) * 100}%` }} />
              </span>
              <span className="pricing-week-values">
                <strong>{percent(expected)}</strong>
                <small>{t("{sold} hoy", { sold: percent(sold) })}</small>
              </span>
              {seeMoney ? <span className="pricing-week-money">{estimate(w.expectedRevenueMinor, currency)}</span> : null}
            </li>
          );
        })}
      </ul>
      <p className="pricing-legend" aria-hidden="true">
        <span className="sold" /> {t("Reservado")} <span className="more" /> {t("Lo que suele llegar todavía")}
      </p>
    </section>
  );
}

// ---- Year over year ---------------------------------------------------------------------------

function Change({ now, before, points = false }: { now: number | null; before: number | null; points?: boolean }) {
  const value = points ? (now === null || before === null ? null : now - before) : delta(now, before);
  if (value === null) return <span className="pricing-delta">—</span>;
  const label = points ? `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(Math.round(value * 100))} pts` : signed(value);
  return <span className={`pricing-delta ${value > 0.005 ? "up" : value < -0.005 ? "down" : ""}`}>{label}</span>;
}

function YearOverYear({ propertyId, today, typeId, currency, seeMoney }: { propertyId: string; today: string; typeId: string; currency: string; seeMoney: boolean }) {
  const { data } = useWorkspace();
  const { t } = useI18n();
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const result = useMemo(() => yearOverYear(data, { propertyId, year, today, inventoryTypeId: typeId || undefined }), [data, propertyId, year, today, typeId]);
  const kpi = (label: string, now: Metrics, before: Metrics | null) => (
    <div>
      <small>{t(label)}</small>
      <strong>{percent(now.occupancy)}</strong>
      <span>
        {before ? (
          <>
            {t("vs {value} el año pasado", { value: percent(before.occupancy) })} <Change now={now.occupancy} before={before.occupancy} points />
          </>
        ) : (
          t("Sin datos del año pasado")
        )}
      </span>
    </div>
  );
  return (
    <section className="pricing-yoy" aria-label={t("Año contra año")}>
      <div className="pricing-filters">
        <label className="field">
          <span>{t("Año")}</span>
          <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear + 1, thisYear, thisYear - 1].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="pricing-kpis">
        {result.ytd ? kpi("Ocupación en lo que va del año", result.ytd.current, result.ytd.previous) : null}
        {result.ahead.current.capacity ? (
          <div>
            <small>{t("Ritmo de los meses que vienen")}</small>
            <strong>{t("{nights} noches", { nights: result.ahead.current.nights })}</strong>
            <span>
              {t("vs {nights} a estas alturas del año pasado", { nights: result.ahead.pace.nights })} <Change now={result.ahead.current.nights} before={result.ahead.pace.nights} />
            </span>
          </div>
        ) : null}
        {seeMoney && result.ytd ? (
          <div>
            <small>{t("Ingresos en lo que va del año")}</small>
            <strong>{money(result.ytd.current.revenueMinor, currency)}</strong>
            <span>
              {result.ytd.previous ? (
                <>
                  {t("vs {amount}", { amount: money(result.ytd.previous.revenueMinor, currency) })} <Change now={result.ytd.current.revenueMinor} before={result.ytd.previous.revenueMinor} />
                </>
              ) : (
                t("Sin datos del año pasado")
              )}
            </span>
          </div>
        ) : null}
      </div>

      <div className="pricing-table" role="table" aria-label={t("Comparación por mes")} style={{ "--pricing-cols": seeMoney ? 4 : 2 } as React.CSSProperties}>
        <div className="pricing-row head" role="row">
          <span role="columnheader">{t("Mes")}</span>
          <span role="columnheader">{t("Ocupación")}</span>
          {seeMoney ? <span role="columnheader">{t("Tarifa promedio")}</span> : null}
          {seeMoney ? <span role="columnheader">{t("Ingresos")}</span> : null}
          <span role="columnheader">{t("Ritmo")}</span>
        </div>
        {result.months.map((m) => (
          <div key={m.month} className={`pricing-row${m.future ? " future" : ""}`} role="row">
            <span role="rowheader" className="pricing-month">
              {monthLabel(m.month)}
              {m.future ? <small>{t("en libros")}</small> : null}
            </span>
            <span role="cell" data-label={t("Ocupación")}>
              <strong>{percent(m.current.occupancy)}</strong>
              <small>
                {percent(m.previous.occupancy)} {m.previousKnown ? <Change now={m.current.occupancy} before={m.previous.occupancy} points /> : null}
              </small>
            </span>
            {seeMoney ? (
              <span role="cell" data-label={t("Tarifa promedio")}>
                <strong>{m.current.adrMinor === null ? "—" : money(m.current.adrMinor, currency)}</strong>
                <small>
                  {m.previous.adrMinor === null ? "—" : money(m.previous.adrMinor, currency)} {m.previousKnown ? <Change now={m.current.adrMinor} before={m.previous.adrMinor} /> : null}
                </small>
              </span>
            ) : null}
            {seeMoney ? (
              <span role="cell" data-label={t("Ingresos")}>
                <strong>{money(m.current.revenueMinor, currency)}</strong>
                <small>
                  {m.previousKnown ? (
                    <>
                      {money(m.previous.revenueMinor, currency)} <Change now={m.current.revenueMinor} before={m.previous.revenueMinor} />
                    </>
                  ) : (
                    "—"
                  )}
                </small>
              </span>
            ) : null}
            <span role="cell" data-label={t("Ritmo")}>
              {m.pace ? (
                <>
                  <strong>{t("{nights} noches", { nights: m.current.nights })}</strong>
                  <small>
                    {t("vs {nights}", { nights: m.pace.nights })} <Change now={m.current.nights} before={m.pace.nights} />
                  </small>
                </>
              ) : (
                <small>—</small>
              )}
            </span>
          </div>
        ))}
      </div>
      <p className="pricing-note">
        {t(
          "Debajo de cada cifra, en gris, está el mismo mes del año pasado. «Ritmo» compara las noches ya reservadas con las que tenías reservadas hace exactamente un año; las reservas canceladas no cuentan en ninguno de los dos.",
        )}
      </p>
    </section>
  );
}

// ---- Limits -----------------------------------------------------------------------------------

function LimitsForm({
  types,
  rules,
  currency,
  initial,
  save,
}: {
  types: { id: string; name: string; baseRateMinor: number }[];
  rules: PricingRule[];
  currency: string;
  initial: string;
  save: (value: Omit<PricingRule, "inventoryTypeId"> & { inventoryTypeId: string }) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [typeId, setTypeId] = useState(initial);
  const type = types.find((x) => x.id === typeId);
  const rule = rules.find((r) => r.inventoryTypeId === typeId) ?? (type ? defaultRule(type, currency) : null);
  const fresh = (r: PricingRule | null) => ({
    floor: r?.floorMinor ? moneyInput(r.floorMinor) : "",
    ceiling: r?.ceilingMinor ? moneyInput(r.ceilingMinor) : "",
    step: r?.maxStepBps ?? 2000,
    rounding: r?.roundingMinor ?? 1000,
    style: r?.style ?? ("balanced" as PricingStyle),
  });
  const [d, setDraft] = useState(() => fresh(rule));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const setD = (next: ReturnType<typeof fresh>) => {
    setDraft(next);
    setError("");
  };
  if (!type || !rule) return <p>{t("Primero agrega un tipo de habitación.")}</p>;
  const used = effectiveLimits({ ...rule, floorMinor: toMinor(d.floor), ceilingMinor: toMinor(d.ceiling) }, type.baseRateMinor);
  const roundLabel = (minor: number) => (minor === 1 ? t("Sin redondeo") : money(minor, currency));
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const floorMinor = d.floor.trim() ? toMinor(d.floor) : null;
        const ceilingMinor = d.ceiling.trim() ? toMinor(d.ceiling) : null;
        if ((d.floor.trim() && !floorMinor) || (d.ceiling.trim() && !ceilingMinor)) return setError(t("Introduce un importe con un máximo de dos decimales."));
        if (floorMinor !== null && ceilingMinor !== null && ceilingMinor < floorMinor) return setError(t("El máximo no puede ser menor que el mínimo."));
        setError("");
        setBusy(true);
        await save({ inventoryTypeId: typeId, floorMinor, ceilingMinor, maxStepBps: d.step, roundingMinor: d.rounding, style: d.style, version: rule.version });
        setBusy(false);
      }}
    >
      <fieldset disabled={busy} className="form-grid">
        {types.length > 1 ? (
          <label className="field field-full">
            <span>{t("Tipo de habitación")}</span>
            <select
              value={typeId}
              onChange={(e) => {
                const next = e.target.value;
                const nextType = types.find((x) => x.id === next);
                setTypeId(next);
                setD(fresh(rules.find((r) => r.inventoryTypeId === next) ?? (nextType ? defaultRule(nextType, currency) : null)));
              }}
            >
              {types.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="field">
          <span>
            {t("Precio mínimo")} ({currency})
          </span>
          <input inputMode="decimal" pattern="\d{1,10}([.,]\d{1,2})?" placeholder={moneyInput(used.floor)} value={d.floor} onChange={(e) => setD({ ...d, floor: e.target.value })} />
        </label>
        <label className="field">
          <span>
            {t("Precio máximo")} ({currency})
          </span>
          <input inputMode="decimal" pattern="\d{1,10}([.,]\d{1,2})?" placeholder={moneyInput(used.ceiling)} value={d.ceiling} onChange={(e) => setD({ ...d, ceiling: e.target.value })} />
        </label>
        <p className="field-full pricing-note pricing-hint">
          {t("Sin llenar, CALA usa del 70% al 160% de tu tarifa base ({base}).", { base: money(type.baseRateMinor, currency) })}
        </p>
        <label className="field">
          <span>{t("Cambio máximo por sugerencia")}</span>
          <select value={d.step} onChange={(e) => setD({ ...d, step: Number(e.target.value) })}>
            {STEPS.map((s) => (
              <option key={s} value={s}>
                {s / 100}%
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t("Redondear precios")}</span>
          <select value={d.rounding} onChange={(e) => setD({ ...d, rounding: Number(e.target.value) })}>
            {ROUNDINGS.map((r) => (
              <option key={r} value={r}>
                {roundLabel(r)}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="field-full pricing-styles">
          <legend>{t("Estilo")}</legend>
          {STYLES.map(([key, label, hint]) => (
            <label key={key} className={d.style === key ? "active" : ""}>
              <input type="radio" name="pricing-style" value={key} checked={d.style === key} onChange={() => setD({ ...d, style: key })} />
              <span>
                <strong>{t(label)}</strong>
                <small>{t(hint)}</small>
              </span>
            </label>
          ))}
        </fieldset>
      </fieldset>
      {error ? (
        <p className="notice error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? t("Guardando…") : t("Guardar límites")}
        </button>
      </div>
    </form>
  );
}
