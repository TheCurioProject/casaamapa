import { addDays } from "../shared/dates";
import { constitutionDay, easter, juarezDay, revolutionDay } from "./holidays";

/**
 * One school year of Mexico's official calendar (SEP): what moves from year to
 * year and no rule can tell. Read once a year by the server
 * (src/lib/cala/ai/seasons.ts); seasons.ts turns it into high season.
 */
export interface SchoolYear {
  /** Year it starts: 2026 is the school year 2026-2027. */
  cycle: number;
  /** First and last day of classes. */
  start: string;
  end: string;
  /** First day of the holidays and the day classes are back. */
  winter: { from: string; back: string };
  easter: { from: string; back: string };
  /** Other weekdays without classes (holidays, teachers' days). */
  off: string[];
}

const isDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/**
 * The school year if every date is where it can be, or null. Whoever read it
 * (the page's own marks or the AI), it must also name the holidays the law
 * fixes: a misread calendar never reaches a hotel's prices.
 */
export function checkSchoolYear(raw: unknown): SchoolYear | null {
  const r = raw as Partial<SchoolYear> | null;
  if (!r || typeof r !== "object" || !Number.isInteger(r.cycle)) return null;
  const y = r.cycle!;
  const { start, end, winter, easter: holy, off } = r;
  const within = (v: unknown, from: string, to: string): v is string => isDate(v) && v >= from && v <= to;
  const sunday = easter(y + 1);
  if (!within(start, `${y}-08-10`, `${y}-09-12`) || !within(end, `${y + 1}-06-10`, `${y + 1}-07-31`)) return null;
  if (!winter || !within(winter.from, `${y}-12-12`, `${y}-12-27`) || !within(winter.back, `${y + 1}-01-02`, `${y + 1}-01-20`)) return null;
  if (!holy || !within(holy.from, addDays(sunday, -14), addDays(sunday, -3)) || !within(holy.back, addDays(sunday, 1), addDays(sunday, 15))) return null;
  if (!Array.isArray(off) || off.length > 60 || !off.every((d) => within(d, start, end))) return null;
  const closed = (d: string) => off.includes(d) || (d >= holy.from && d < holy.back) || [0, 6].includes(new Date(d).getUTCDay());
  if (![`${y}-09-16`, revolutionDay(y), constitutionDay(y + 1), juarezDay(y + 1)].every(closed)) return null;
  return { cycle: y, start, end, winter: { from: winter.from, back: winter.back }, easter: { from: holy.from, back: holy.back }, off: [...new Set(off)].sort() };
}
