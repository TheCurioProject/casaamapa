import type { InventoryType, State } from "../model";
import { addDays } from "../shared/dates";
import { performance, type AnalyticsState, type PerformanceDay } from "./performance";
import { marketSummary } from "./market";
import { isImportedStay } from "../calendar/stays";
import { seasonOn } from "../calendar/seasons";

/**
 * CALA Intelligence: price suggestions, forecast and year-over-year,
 * computed in the browser from the panel's own data (no server cost).
 *
 * Every suggestion is a rule a person can check, with its reasons:
 *   expected occupancy = sold now + what usually still arrives
 *                        (typical final occupancy × share not yet booked at
 *                        this lead time, from the hotel's own booking curve)
 *   high expected occupancy → raise; little time and much to sell → lower;
 *   high season → bring the price up to a margin over the base rate (once
 *   there, the season asks for nothing more), and never lower it;
 *   far dates never go down; the hotel's floor, ceiling, largest step and
 *   rounding always win. Nothing is applied without the hotel choosing it.
 */
export type IntelligenceState = AnalyticsState &
  Pick<State, "rateDays" | "marketObservations"> & { properties: State["properties"] };

export type PricingStyle = "conservative" | "balanced" | "dynamic";
export interface PricingRule {
  inventoryTypeId: string;
  floorMinor: number | null;
  ceilingMinor: number | null;
  maxStepBps: number;
  roundingMinor: number;
  style: PricingStyle;
  version: number;
}
/** A sentence to translate (Spanish template with {placeholders}; values whose key ends in Minor are money). */
export interface Reason {
  text: string;
  values?: Record<string, string | number>;
}
export interface Suggestion {
  inventoryTypeId: string;
  date: string;
  currentMinor: number;
  suggestedMinor: number;
  changeBps: number;
  version: number;
  sold: number;
  capacity: number;
  expectedOccupancy: number;
  confidence: "low" | "medium" | "high";
  /** Name of the high season of this night, if any. */
  season: string | null;
  reasons: Reason[];
}

const ACTIVE = ["pending", "confirmed", "checked_in", "checked_out"];
const DAY = 86400000;
const between = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const pct = (n: number) => Math.round(n * 100);

export function defaultRule(type: Pick<InventoryType, "id" | "baseRateMinor">, currency: string): PricingRule {
  const rounding = currency === "MXN" || currency === "COP" || currency === "CLP" ? 1000 : 100;
  return {
    inventoryTypeId: type.id,
    floorMinor: null,
    ceilingMinor: null,
    maxStepBps: 2000,
    roundingMinor: rounding,
    style: "balanced",
    version: 0,
  };
}

/** The floor and ceiling actually used: the hotel's, or 70 % and 160 % of the base rate. */
export function effectiveLimits(rule: PricingRule, baseRateMinor: number) {
  const floor = rule.floorMinor ?? Math.max(100, Math.round(baseRateMinor * 0.7));
  const ceiling = rule.ceilingMinor ?? Math.max(floor, Math.round(baseRateMinor * 1.6));
  return { floor, ceiling };
}

// ---- The hotel's own booking curve -------------------------------------------------

/** Day the stay was booked, in the property's timezone. */
function bookedOn(createdAt: string, timeZone: string) {
  const t = Date.parse(createdAt);
  if (!Number.isFinite(t)) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
  } catch {
    return new Date(t).toISOString().slice(0, 10);
  }
}

// Typical small hotels in Mexico when there is no history yet: share of nights already booked N days before.
const FALLBACK: [number, number][] = [
  [0, 1],
  [1, 0.96],
  [3, 0.9],
  [7, 0.8],
  [14, 0.67],
  [21, 0.57],
  [30, 0.47],
  [45, 0.35],
  [60, 0.27],
  [90, 0.17],
  [120, 0.11],
  [180, 0.06],
  [365, 0],
];
function interpolate(points: [number, number][], lead: number) {
  if (lead <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++)
    if (lead <= points[i][0]) {
      const [x0, y0] = points[i - 1],
        [x1, y1] = points[i];
      return y0 + ((y1 - y0) * (lead - x0)) / (x1 - x0);
    }
  return points[points.length - 1][1];
}

export interface BookingCurve {
  /** Share of a night's final bookings already made when `lead` days remain. */
  share: (lead: number) => number;
  nights: number;
  own: boolean;
}

/** From the last year of stays: for each sold night, how many days before it was booked. */
export function bookingCurve(state: IntelligenceState, propertyId: string, today: string): BookingCurve {
  const tz = state.properties.find((p) => p.id === propertyId)?.timezone ?? "America/Mexico_City";
  const from = addDays(today, -365);
  const leads: number[] = [];
  for (const r of state.reservations) {
    if (r.propertyId !== propertyId || !ACTIVE.includes(r.status) || r.departure <= from || r.arrival >= today) continue;
    const booked = bookedOn(r.createdAt, tz);
    if (!booked) continue;
    for (let d = r.arrival < from ? from : r.arrival; d < r.departure && d < today; d = addDays(d, 1)) {
      const lead = between(booked, d);
      if (lead >= 0) leads.push(lead);
    }
  }
  leads.sort((a, b) => a - b);
  // Too few nights to trust: the typical curve, gently mixed with what there is.
  const own = leads.length >= 60;
  const measured = (lead: number) => {
    if (!leads.length) return interpolate(FALLBACK, lead);
    let lo = 0,
      hi = leads.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (leads[mid] < lead) lo = mid + 1;
      else hi = mid;
    }
    return (leads.length - lo) / leads.length;
  };
  const weight = Math.min(1, leads.length / 200);
  return {
    share: (lead) => {
      const l = Math.max(0, lead);
      return weight * measured(l) + (1 - weight) * interpolate(FALLBACK, l);
    },
    nights: leads.length,
    own,
  };
}

// ---- Typical occupancy (weekday and last year) ---------------------------------------

interface History {
  /** Occupancy of each past day, by date. */
  byDate: Map<string, number>;
  /** Average occupancy per weekday (0 = Sunday), null without enough days. */
  weekday: (number | null)[];
  days: number;
}
const occupancyOf = (d: PerformanceDay) => {
  const free = d.capacity - d.blocked;
  return free > 0 ? Math.min(1, d.occupied / free) : null;
};

/** Arrival of the first stay known to CALA, imported ones included. */
function firstStay(state: IntelligenceState, propertyId: string, counts: (status: string) => boolean) {
  return [
    ...state.reservations.filter((r) => r.propertyId === propertyId && counts(r.status)),
    ...state.blocks.filter((b) => b.propertyId === propertyId && isImportedStay(b)),
  ].reduce<string | null>((min, s) => (min === null || s.arrival < min ? s.arrival : min), null);
}

/** The last 371 days of one room type, from the hotel's first stay on (months before CALA are not "empty"). */
function history(state: IntelligenceState, propertyId: string, typeId: string, today: string): History {
  const first = firstStay(state, propertyId, (status) => ACTIVE.includes(status));
  const start = first && first > addDays(today, -371) ? first : addDays(today, -371);
  const byDate = new Map<string, number>();
  const sums = Array(7).fill(0),
    counts = Array(7).fill(0);
  if (first && start < today) {
    const days = performance(state, { propertyId, inventoryTypeId: typeId, start, end: today }).days;
    for (const d of days) {
      const occ = occupancyOf(d);
      if (occ === null) continue;
      byDate.set(d.date, occ);
      const w = new Date(`${d.date}T12:00:00Z`).getUTCDay();
      sums[w] += occ;
      counts[w]++;
    }
  }
  return { byDate, weekday: sums.map((s, i) => (counts[i] >= 3 ? s / counts[i] : null)), days: byDate.size };
}

// ---- Suggestions ------------------------------------------------------------------------------

const STEPS: Record<PricingStyle, { bigUp: number; up: number; down: number; bigDown: number }> = {
  conservative: { bigUp: 0.1, up: 0.05, down: 0.05, bigDown: 0.08 },
  balanced: { bigUp: 0.15, up: 0.08, down: 0.08, bigDown: 0.12 },
  dynamic: { bigUp: 0.22, up: 0.12, down: 0.1, bigDown: 0.18 },
};
/** How far above the base rate high season is worth, by style. */
const SEASON: Record<PricingStyle, { high: number; peak: number }> = {
  conservative: { high: 0.1, peak: 0.2 },
  balanced: { high: 0.15, peak: 0.3 },
  dynamic: { high: 0.25, peak: 0.45 },
};
const roundTo = (minor: number, step: number) => Math.max(step, Math.round(minor / step) * step);

export interface SuggestInput {
  propertyId: string;
  ratePlanId: string;
  today: string;
  days: number;
  rules: PricingRule[];
}

export function suggestPrices(state: IntelligenceState, input: SuggestInput): Suggestion[] {
  const property = state.properties.find((p) => p.id === input.propertyId);
  if (!property || !input.ratePlanId) return [];
  const currency = property.currency;
  const end = addDays(input.today, Math.min(Math.max(input.days, 1), 180));
  const curve = bookingCurve(state, input.propertyId, input.today);
  const rates = new Map<string, State["rateDays"][number]>();
  for (const d of state.rateDays) if (d.ratePlanId === input.ratePlanId) rates.set(`${d.inventoryTypeId}|${d.date}`, d);
  const market = state.marketObservations.filter((m) => m.propertyId === input.propertyId);
  const out: Suggestion[] = [];

  for (const type of state.inventoryTypes) {
    if (type.propertyId !== input.propertyId || type.active === false) continue;
    const rule = input.rules.find((r) => r.inventoryTypeId === type.id) ?? defaultRule(type, currency);
    const { floor, ceiling } = effectiveLimits(rule, type.baseRateMinor);
    const steps = STEPS[rule.style];
    const past = history(state, input.propertyId, type.id, input.today);
    const ahead = performance(state, { propertyId: input.propertyId, inventoryTypeId: type.id, start: input.today, end, includePending: true }).days;
    for (const night of ahead) {
      const capacity = night.capacity - night.blocked;
      if (capacity <= 0) continue;
      const rate = rates.get(`${type.id}|${night.date}`);
      if (rate?.closed) continue;
      const current = rate && rate.amountMinor > 0 ? rate.amountMinor : type.baseRateMinor;
      if (current <= 0) continue;
      const sold = Math.min(night.occupied, capacity);
      const soldOcc = sold / capacity;
      const lead = between(input.today, night.date);
      const reasons: Reason[] = [];

      // Typical final occupancy of this night: same night last year (same weekday) and this weekday.
      const lastYear = past.byDate.get(addDays(night.date, -364)) ?? null;
      const weekday = past.weekday[new Date(`${night.date}T12:00:00Z`).getUTCDay()];
      const known = [lastYear, weekday].filter((x): x is number => x !== null);
      const typical = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0.5;
      const share = curve.share(lead);
      const expected = Math.min(1, soldOcc + typical * (1 - share) * (1 - soldOcc));
      const confidence: Suggestion["confidence"] = curve.own && known.length === 2 ? "high" : curve.nights >= 20 || known.length ? "medium" : "low";

      reasons.push(
        lead === 0
          ? { text: "Vendiste {sold} de {capacity} para hoy.", values: { sold, capacity } }
          : { text: "Vendiste {sold} de {capacity} y faltan {days} días.", values: { sold, capacity, days: lead } },
      );
      if (lead > 0 && sold < capacity)
        reasons.push({ text: "Con tu ritmo de reservas, esta noche terminaría cerca de {expected}% ocupada.", values: { expected: pct(expected) } });
      if (lastYear !== null) reasons.push({ text: "Hace un año, el mismo día de la semana, estuvo al {occupancy}%.", values: { occupancy: pct(lastYear) } });
      else if (weekday !== null) reasons.push({ text: "Este día de la semana sueles llenar {occupancy}%.", values: { occupancy: pct(weekday) } });

      let change = 0;
      if (sold >= capacity) continue; // Nothing left to sell at any price.
      if (expected >= 0.9) change = steps.bigUp;
      else if (expected >= 0.75) change = steps.up;
      else if (lead <= 10 && expected < 0.25) change = -steps.bigDown;
      else if (lead <= 21 && expected < 0.4) change = -steps.down;
      // High season never lowers. It raises towards its margin over the base rate, unless the date is here and nobody came.
      const season = seasonOn(night.date, property.country);
      if (season) {
        const room = (type.baseRateMinor * (1 + SEASON[rule.style][season.level])) / current - 1;
        change = Math.max(change, 0);
        if ((lead > 10 || expected >= 0.4) && room > 0.03 && room > change) {
          change = room;
          reasons.push({ text: "Es temporada alta ({season}): suele haber más demanda y tu precio está cerca del normal.", values: { season: season.name } });
        }
      }
      if (change > 0 && expected >= 0.75) reasons.push({ text: "Se espera alta demanda: puedes cobrar un poco más." });
      if (change < 0) reasons.push({ text: "Quedan pocos días y mucho por vender: bajar un poco ayuda a llenar." });

      // The market sample, when the hotel imported one for this night.
      const sample = marketSummary(market, night.date, addDays(night.date, 1), currency, input.today);
      if (sample.adrMinor !== null && sample.oldestObservation && between(sample.oldestObservation, input.today) <= 45) {
        reasons.push({ text: "La muestra de mercado cobra {marketMinor} por noche.", values: { marketMinor: sample.adrMinor } });
        if (expected >= 0.6 && current < sample.adrMinor * 0.85) change += 0.05;
        else if (expected < 0.4 && lead <= 30 && current > sample.adrMinor * 1.3) change -= 0.05;
      }
      // Far dates never go down: there is still time to sell them.
      if (lead > 45 && change < 0) change = 0;

      const step = rule.maxStepBps / 10000;
      let target = current * (1 + Math.max(-step, Math.min(step, change)));
      if (Math.abs(change) > step) reasons.push({ text: "Limitado a {step}% por ajuste, como lo configuraste.", values: { step: Math.round(step * 100) } });
      if (current < floor) {
        target = Math.max(target, floor);
        reasons.push({ text: "Tu precio actual está por debajo del mínimo que fijaste." });
      } else if (current > ceiling) {
        target = Math.min(target, ceiling);
        reasons.push({ text: "Tu precio actual está por encima del máximo que fijaste." });
      }
      let suggested = roundTo(Math.min(ceiling, Math.max(floor, target)), rule.roundingMinor);
      if (suggested > ceiling) suggested -= rule.roundingMinor;
      if (suggested < floor) suggested += rule.roundingMinor;
      const diff = suggested - current;
      // Tiny moves are noise.
      if (diff === 0 || Math.abs(diff) < Math.max(rule.roundingMinor, current * 0.03)) continue;
      out.push({
        inventoryTypeId: type.id,
        date: night.date,
        currentMinor: current,
        suggestedMinor: suggested,
        changeBps: Math.round((diff / current) * 10000),
        version: rate?.version ?? 0,
        sold,
        capacity,
        expectedOccupancy: expected,
        confidence,
        season: season?.name ?? null,
        reasons,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.inventoryTypeId.localeCompare(b.inventoryTypeId));
}

// ---- Forecast ----------------------------------------------------------------------------------

export interface ForecastWeek {
  start: string;
  end: string;
  capacity: number;
  soldNights: number;
  expectedNights: number;
  soldRevenueMinor: number;
  expectedRevenueMinor: number;
}

/** The next weeks: what is on the books, and what usually still arrives at today's prices. */
export function forecast(state: IntelligenceState, input: { propertyId: string; ratePlanId: string; today: string; weeks: number }) {
  const curve = bookingCurve(state, input.propertyId, input.today);
  const weeks: ForecastWeek[] = Array.from({ length: Math.min(Math.max(input.weeks, 1), 26) }, (_, i) => ({
    start: addDays(input.today, i * 7),
    end: addDays(input.today, (i + 1) * 7),
    capacity: 0,
    soldNights: 0,
    expectedNights: 0,
    soldRevenueMinor: 0,
    expectedRevenueMinor: 0,
  }));
  const end = weeks[weeks.length - 1].end;
  const rates = new Map<string, number>();
  for (const d of state.rateDays) if (d.ratePlanId === input.ratePlanId && d.amountMinor > 0) rates.set(`${d.inventoryTypeId}|${d.date}`, d.amountMinor);
  for (const type of state.inventoryTypes) {
    if (type.propertyId !== input.propertyId || type.active === false) continue;
    const past = history(state, input.propertyId, type.id, input.today);
    const ahead = performance(state, { propertyId: input.propertyId, inventoryTypeId: type.id, start: input.today, end, includePending: true }).days;
    for (const night of ahead) {
      const week = weeks[Math.floor(between(input.today, night.date) / 7)];
      const capacity = night.capacity - night.blocked;
      if (!week || capacity <= 0) continue;
      const sold = Math.min(night.occupied, capacity);
      const lastYear = past.byDate.get(addDays(night.date, -364)) ?? null;
      const weekday = past.weekday[new Date(`${night.date}T12:00:00Z`).getUTCDay()];
      const known = [lastYear, weekday].filter((x): x is number => x !== null);
      const typical = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0.5;
      const more = (capacity - sold) * typical * (1 - curve.share(between(input.today, night.date)));
      const price = rates.get(`${type.id}|${night.date}`) ?? type.baseRateMinor;
      week.capacity += capacity;
      week.soldNights += sold;
      week.expectedNights += sold + more;
      week.soldRevenueMinor += night.roomRevenueMinor;
      week.expectedRevenueMinor += night.roomRevenueMinor + Math.round(more * price);
    }
  }
  return { weeks, ownCurve: curve.own, historyNights: curve.nights };
}

// ---- Year over year ---------------------------------------------------------------------------

export interface MonthCompare {
  month: number;
  start: string;
  end: string;
  /** This year: final for past months, on the books for the rest. */
  current: Metrics;
  /** Last year, final. */
  previous: Metrics;
  /** Last year as it stood on this same date (only for months still to come). */
  pace: Metrics | null;
  /** False when the hotel had no stays yet in that month a year before. */
  previousKnown: boolean;
  future: boolean;
}
export interface Metrics {
  nights: number;
  /** Nights with a price in CALA: imported stays have none and stay out of ADR. */
  pricedNights: number;
  capacity: number;
  revenueMinor: number;
  occupancy: number | null;
  adrMinor: number | null;
  revparMinor: number | null;
}
function metrics(days: PerformanceDay[]): Metrics {
  const nights = days.reduce((n, d) => n + d.occupied, 0);
  const pricedNights = days.reduce((n, d) => n + d.occupied - d.unpriced, 0);
  const capacity = days.reduce((n, d) => n + d.capacity - d.blocked, 0);
  const revenueMinor = days.reduce((n, d) => n + d.roomRevenueMinor, 0);
  return {
    nights,
    pricedNights,
    capacity,
    revenueMinor,
    occupancy: capacity ? nights / capacity : null,
    adrMinor: pricedNights ? Math.round(revenueMinor / pricedNights) : null,
    revparMinor: capacity ? Math.round(revenueMinor / capacity) : null,
  };
}
const monthEnd = (start: string) => {
  const [y, m] = start.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
};

/**
 * Each month of `year` against the same month a year before. For months still
 * to come, also last year "at this point": the stays that were already booked
 * 364 days ago (cancelled stays are left out, since the panel does not know
 * when they were cancelled).
 */
export function yearOverYear(state: IntelligenceState, input: { propertyId: string; year: number; today: string; inventoryTypeId?: string }) {
  const tz = state.properties.find((p) => p.id === input.propertyId)?.timezone ?? "America/Mexico_City";
  const cutoff = addDays(input.today, -364);
  const pacedState: IntelligenceState = {
    ...state,
    reservations: state.reservations.filter((r) => {
      const booked = bookedOn(r.createdAt, tz);
      return booked !== null && booked <= cutoff;
    }),
    // Imported stays carry no booking date, so they cannot be placed at this point.
    blocks: state.blocks.filter((b) => !isImportedStay(b)),
  };
  // Months before the hotel's first stay in CALA have no data: they are not empty months.
  const first = firstStay(state, input.propertyId, (status) => status !== "cancelled");
  const known = (end: string) => first !== null && end > first;
  const unknown = (m: Metrics): Metrics => ({ ...m, occupancy: null, adrMinor: null, revparMinor: null });
  const months: MonthCompare[] = [];
  for (let m = 1; m <= 12; m++) {
    const start = `${input.year}-${String(m).padStart(2, "0")}-01`,
      end = monthEnd(start);
    const prevStart = `${input.year - 1}-${String(m).padStart(2, "0")}-01`,
      prevEnd = monthEnd(prevStart);
    const filter = { propertyId: input.propertyId, inventoryTypeId: input.inventoryTypeId, includePending: true };
    const future = end > input.today;
    months.push({
      month: m,
      start,
      end,
      current: metrics(performance(state, { ...filter, start, end }).days),
      previous: known(prevEnd) ? metrics(performance(state, { ...filter, start: prevStart, end: prevEnd }).days) : unknown(metrics([])),
      pace: future && known(prevEnd) ? metrics(performance(pacedState, { ...filter, start: prevStart, end: prevEnd }).days) : null,
      previousKnown: known(prevEnd),
      future,
    });
  }
  const total = (pick: (m: MonthCompare) => Metrics | null, only?: (m: MonthCompare) => boolean) =>
    months
      .filter((m) => !only || only(m))
      .map(pick)
      .reduce<Metrics>(
        (a, b) => {
          if (!b) return a;
          const nights = a.nights + b.nights,
            pricedNights = a.pricedNights + b.pricedNights,
            capacity = a.capacity + b.capacity,
            revenueMinor = a.revenueMinor + b.revenueMinor;
          return { nights, pricedNights, capacity, revenueMinor, occupancy: capacity ? nights / capacity : null, adrMinor: pricedNights ? Math.round(revenueMinor / pricedNights) : null, revparMinor: capacity ? Math.round(revenueMinor / capacity) : null };
        },
        { nights: 0, pricedNights: 0, capacity: 0, revenueMinor: 0, occupancy: null, adrMinor: null, revparMinor: null },
      );
  // Year to date: only the days already lived, against the same calendar days a year before.
  const ytdEnd = input.today < `${input.year + 1}-01-01` ? input.today : `${input.year + 1}-01-01`;
  const sameDayBefore = (d: string) => {
    const moved = `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
    return Number.isNaN(Date.parse(`${moved}T00:00:00Z`)) || new Date(`${moved}T00:00:00Z`).toISOString().slice(0, 10) !== moved ? addDays(moved.slice(0, 8) + "28", 1) : moved;
  };
  const scope = { propertyId: input.propertyId, inventoryTypeId: input.inventoryTypeId };
  const ytd =
    ytdEnd > `${input.year}-01-01`
      ? {
          current: metrics(performance(state, { ...scope, start: `${input.year}-01-01`, end: ytdEnd }).days),
          // Only when the hotel already had stays from the start of last year.
          previous: first !== null && first <= `${input.year - 1}-01-01` ? metrics(performance(state, { ...scope, start: `${input.year - 1}-01-01`, end: sameDayBefore(ytdEnd) }).days) : null,
        }
      : null;
  return {
    months,
    year: { current: total((m) => m.current), previous: total((m) => m.previous) },
    ahead: { current: total((m) => m.current, (m) => m.future), pace: total((m) => m.pace, (m) => m.future) },
    ytd,
  };
}

/** Relative change, or null when there is nothing to compare with. */
export const delta = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : (now - before) / before);
