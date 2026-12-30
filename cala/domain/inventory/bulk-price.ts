import { addDays, isDate } from "../shared/dates";

/** Changing the price of many nights at once (Tarifas › Precio por lote). */
export type BulkMode = "set" | "up" | "down";
export interface BulkChange {
  mode: BulkMode;
  /** Amount in minor units, or basis points when `percent`. */
  value: number;
  percent: boolean;
  /** Round the result to a multiple of this (minor units); 1 = exact. */
  roundingMinor: number;
}
/** As many nights as one request accepts (the database checks it again). */
export const BULK_MAX_NIGHTS = 3000;
export const PRICE_MIN = 100;
export const PRICE_MAX = 100_000_000_000;

/** The new price of a night, or null when it would not be a valid price. */
export function bulkPrice(currentMinor: number, change: BulkChange): number | null {
  if (!Number.isFinite(change.value) || change.value <= 0) return null;
  if (change.mode === "set") return change.value >= PRICE_MIN && change.value <= PRICE_MAX ? change.value : null;
  const delta = change.percent ? (currentMinor * change.value) / 10000 : change.value;
  const step = Math.max(1, change.roundingMinor);
  const next = Math.round((currentMinor + (change.mode === "up" ? delta : -delta)) / step) * step;
  return next >= PRICE_MIN && next <= PRICE_MAX ? next : null;
}

/** Nights of [from, to] that fall on the chosen weekdays (0 = Sunday). */
export function bulkDates(from: string, to: string, weekdays: ReadonlySet<number>): string[] {
  if (!isDate(from) || !isDate(to) || to < from) return [];
  const out: string[] = [];
  for (let d = from, i = 0; d <= to && i <= 730; d = addDays(d, 1), i++)
    if (weekdays.has(new Date(d + "T12:00:00Z").getUTCDay())) out.push(d);
  return out;
}
