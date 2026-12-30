"use client";
import { useMemo, useState } from "react";
import { api, useWorkspace } from "@/cala/features/workspace/context";
import { Modal } from "@/cala/components/ui/primitives";
import { money, shortDate } from "@/cala/lib/format";
import { addDays } from "@/cala/domain/shared/dates";
import { parseMoney } from "@/cala/domain/shared/money";
import { useI18n } from "@/cala/lib/i18n";
import { seasonsBetween } from "@/cala/domain/calendar/seasons";
import { BULK_MAX_NIGHTS, bulkDates, bulkPrice, type BulkMode } from "@/cala/domain/inventory/bulk-price";
import type { InventoryType } from "@/cala/domain/model";

/**
 * Precio por lote: which spaces, which nights, which change. The result is
 * shown before applying, and the server writes all the nights or none.
 */
const WEEK: [number, string, string][] = [
  [1, "L", "Lunes"],
  [2, "M", "Martes"],
  [3, "X", "Miércoles"],
  [4, "J", "Jueves"],
  [5, "V", "Viernes"],
  [6, "S", "Sábado"],
  [0, "D", "Domingo"],
];
const DAYS: [string, number[]][] = [
  ["Todos los días", [0, 1, 2, 3, 4, 5, 6]],
  ["Viernes y sábado", [5, 6]],
  ["Domingo a jueves", [0, 1, 2, 3, 4]],
];
const ROUNDINGS = [1, 100, 500, 1000, 5000, 10000];
const endOfMonth = (date: string) => {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export function BulkPriceDialog({
  types,
  plan,
  planName,
  month,
  currency,
  cell,
  onClose,
}: {
  types: InventoryType[];
  plan: string;
  /** Named only when there is more than one. */
  planName: string;
  /** First day of the month in view. */
  month: string;
  currency: string;
  cell: (type: InventoryType, date: string) => { amountMinor: number; version: number };
  onClose: () => void;
}) {
  const { data, notify, refresh } = useWorkspace();
  const { t } = useI18n();
  const country = data.properties.find((p) => p.id === data.currentPropertyId)?.country;
  const first = month > data.today ? month : data.today;
  const last = addDays(data.today, 730);
  const [chosen, setChosen] = useState(() => new Set(types.filter((x) => x.active !== false).map((x) => x.id)));
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(endOfMonth(first));
  const [weekdays, setWeekdays] = useState(() => new Set(DAYS[0][1]));
  const [mode, setMode] = useState<BulkMode>("up");
  const [percent, setPercent] = useState(true);
  const [value, setValue] = useState("");
  const [rounding, setRounding] = useState(["MXN", "COP", "CLP"].includes(currency) ? 1000 : 100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const ranges = useMemo(
    () => [
      { key: "month", label: t("Mes en pantalla"), from: first, to: endOfMonth(first), season: false },
      { key: "30", label: t("Próximos {count} días", { count: 30 }), from: data.today, to: addDays(data.today, 29), season: false },
      { key: "90", label: t("Próximos {count} días", { count: 90 }), from: data.today, to: addDays(data.today, 89), season: false },
      // Under a year, so the same season is not listed twice.
      ...seasonsBetween(data.today, addDays(data.today, 340), country).map((s) => ({
        key: s.name + s.start,
        label: t(s.name),
        from: s.start > data.today ? s.start : data.today,
        to: s.end,
        season: true,
      })),
    ],
    [t, first, data.today, country],
  );

  const byPercent = percent && mode !== "set";
  let amount: number | null = null;
  let invalid = "";
  if (value.trim()) {
    if (byPercent) {
      const n = Number(value.replace(",", ".").replace("%", "").trim());
      if (Number.isFinite(n) && n > 0 && n <= 500 && (mode === "up" || n < 100)) amount = Math.round(n * 100);
      else invalid = t(mode === "up" ? "Escribe un porcentaje entre 0 y 500." : "Escribe un porcentaje menor a 100.");
    } else
      try {
        amount = parseMoney(value);
        if (amount <= 0) invalid = t("Escribe un importe mayor a cero.");
      } catch (e) {
        invalid = e instanceof Error ? e.message : t("Importe no válido");
      }
  }
  const dates = useMemo(() => bulkDates(from, to, weekdays), [from, to, weekdays]);
  const spaces = types.filter((x) => chosen.has(x.id));
  const total = dates.length * spaces.length;
  const tooMany = total > BULK_MAX_NIGHTS;
  const plans =
    amount !== null && !invalid && !tooMany
      ? spaces.map((type) => {
          const nights = dates.map((date) => {
            const now = cell(type, date);
            return { date, now: now.amountMinor, version: now.version, next: bulkPrice(now.amountMinor, { mode, value: amount!, percent: byPercent, roundingMinor: rounding }) };
          });
          return { type, nights, changes: nights.filter((n) => n.next !== null && n.next !== n.now) };
        })
      : [];
  const impossible = plans.some((p) => p.nights.some((n) => n.next === null));
  const changes = plans.reduce((n, p) => n + p.changes.length, 0);
  const problem =
    to < from
      ? t("La fecha final debe ser igual o posterior a la inicial.")
      : !spaces.length
        ? t("Elige al menos un alojamiento.")
        : !dates.length
          ? t("Ninguna noche de ese período cae en los días elegidos.")
          : tooMany
            ? t("Son {count} noches y el máximo por lote es {max}. Elige menos fechas o alojamientos.", { count: total, max: BULK_MAX_NIGHTS })
            : invalid || (impossible ? t("Con ese cambio alguna noche quedaría sin un precio válido.") : "");
  const span = (values: number[]) => {
    const low = Math.min(...values),
      high = Math.max(...values);
    return low === high ? money(low, currency) : `${money(low, currency)} – ${money(high, currency)}`;
  };
  const toggle = <T,>(set: Set<T>, item: T) => {
    const next = new Set(set);
    if (!next.delete(item)) next.add(item);
    return next;
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || problem || !changes) return;
    setBusy(true);
    setError("");
    try {
      const { applied } = await api<{ applied: number }>("/api/tarifas", {
        method: "POST",
        body: JSON.stringify({
          propertyId: data.currentPropertyId,
          ratePlanId: plan,
          types: plans.filter((p) => p.changes.length).map((p) => ({ id: p.type.id, nights: p.changes.map((n) => [n.date, n.next, n.version]) })),
        }),
      });
      notify(t("{count} precios actualizados", { count: applied }));
      onClose();
      await refresh().catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : t("No pudimos guardar. Inténtalo de nuevo."));
      if ((e as { code?: string })?.code === "VERSION_CONFLICT") await refresh().catch(() => {});
      setBusy(false);
    }
  }

  return (
    <Modal title={t("Precio por lote")} onClose={onClose} wide>
      <form className="bulk" onSubmit={submit}>
        {planName ? <p className="bulk-note">{t("Se cambia el plan «{name}».", { name: planName })}</p> : null}
        {types.length > 1 ? (
          <fieldset>
            <legend>{t("Alojamientos")}</legend>
            <div className="bulk-chips">
              <button
                type="button"
                className="bulk-chip"
                aria-pressed={spaces.length === types.length}
                onClick={() => setChosen(new Set(spaces.length === types.length ? [] : types.map((x) => x.id)))}
              >
                {t("Todos")}
              </button>
              {types.map((x) => (
                <button key={x.id} type="button" className="bulk-chip" aria-pressed={chosen.has(x.id)} onClick={() => setChosen((s) => toggle(s, x.id))} data-no-translate>
                  {x.name}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}

        <fieldset>
          <legend>{t("Fechas")}</legend>
          <div className="bulk-chips bulk-scroll">
            {ranges.map((r) => (
              <button
                key={r.key}
                type="button"
                className={`bulk-chip${r.season ? " is-season" : ""}`}
                aria-pressed={from === r.from && to === r.to}
                title={`${shortDate(r.from)} – ${shortDate(r.to)}`}
                onClick={() => {
                  setFrom(r.from);
                  setTo(r.to);
                }}
              >
                {r.label}
              </button>
            ))}
          </div>
          <div className="bulk-dates">
            <label className="field">
              <span>{t("Desde")}</span>
              <input
                type="date"
                required
                value={from}
                min={data.today}
                max={last}
                onChange={(e) => {
                  if (!e.target.value) return;
                  setFrom(e.target.value);
                  if (to < e.target.value) setTo(e.target.value);
                }}
              />
            </label>
            <label className="field">
              <span>{t("Hasta (incluido)")}</span>
              <input type="date" required value={to} min={from} max={last} onChange={(e) => e.target.value && setTo(e.target.value)} />
            </label>
          </div>
          <div className="bulk-chips">
            {DAYS.map(([label, list]) => (
              <button
                key={label}
                type="button"
                className="bulk-chip"
                aria-pressed={list.length === weekdays.size && list.every((d) => weekdays.has(d))}
                onClick={() => setWeekdays(new Set(list))}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <div className="bulk-week" role="group" aria-label={t("Días de la semana")}>
            {WEEK.map(([day, short, name]) => (
              <button key={day} type="button" aria-label={t(name)} aria-pressed={weekdays.has(day)} onClick={() => setWeekdays((s) => toggle(s, day))}>
                {short}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>{t("Cambio")}</legend>
          <div className="segmented-control bulk-mode" role="group" aria-label={t("Cambio")}>
            {(
              [
                ["up", "Subir"],
                ["down", "Bajar"],
                ["set", "Precio fijo"],
              ] as [BulkMode, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={mode === key ? "active" : ""}
                aria-pressed={mode === key}
                onClick={() => {
                  // "15" as a percentage is not "15" as a price.
                  if ((key === "set") !== (mode === "set")) setValue("");
                  setMode(key);
                }}
              >
                {t(label)}
              </button>
            ))}
          </div>
          <div className="bulk-dates">
            <label className="field">
              <span>{mode === "set" ? t("Precio por noche ({currency})", { currency }) : byPercent ? t("Porcentaje") : t("Importe por noche ({currency})", { currency })}</span>
              <input inputMode="decimal" autoComplete="off" value={value} placeholder={byPercent ? "15" : mode === "set" ? "2500" : "200"} onChange={(e) => setValue(e.target.value)} />
            </label>
            {mode !== "set" ? (
              <label className="field">
                <span>{t("Cambiar por")}</span>
                <select
                  value={percent ? "percent" : "amount"}
                  onChange={(e) => {
                    setPercent(e.target.value === "percent");
                    setValue("");
                  }}
                >
                  <option value="percent">{t("Porcentaje (%)")}</option>
                  <option value="amount">{t("Importe ({currency})", { currency })}</option>
                </select>
              </label>
            ) : null}
            {mode !== "set" ? (
              <label className="field">
                <span>{t("Redondear a")}</span>
                <select value={rounding} onChange={(e) => setRounding(Number(e.target.value))}>
                  {ROUNDINGS.map((r) => (
                    <option key={r} value={r}>
                      {r === 1 ? t("Sin redondear") : money(r, currency)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        </fieldset>

        {changes > 0 && !problem ? (
          <section className="bulk-preview" aria-label={t("Así quedarán")}>
            <strong>{t("Así quedarán")}</strong>
            <ul>
              {plans
                .filter((p) => p.changes.length)
                .map((p) => (
                  <li key={p.type.id}>
                    <span data-no-translate>{p.type.name}</span>
                    <span>
                      <s>{span(p.changes.map((n) => n.now))}</s> <b>{span(p.changes.map((n) => n.next!))}</b>
                    </span>
                  </li>
                ))}
            </ul>
          </section>
        ) : null}
        <p className="bulk-note">{t("Solo cambia el precio: la estancia mínima, los cierres y las demás restricciones de cada noche se quedan como están.")}</p>
        {error || problem ? (
          <div className={`notice ${error ? "error" : "warning"}`} role="alert">
            {error || problem}
          </div>
        ) : amount !== null && !changes ? (
          <p className="bulk-note" role="status">
            {t("Esas noches ya tienen ese precio.")}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
            {t("Cancelar")}
          </button>
          <button className="button primary" disabled={busy || Boolean(problem) || !changes}>
            {busy ? t("Guardando…") : changes && !problem ? t("Aplicar a {count} noches", { count: changes }) : t("Aplicar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
