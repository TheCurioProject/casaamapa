import { addDays } from "../shared/dates";
import { constitutionDay, easter, iso, juarezDay, revolutionDay } from "./holidays";
import { checkSchoolYear, type SchoolYear } from "./school-year";

export { easter };

/**
 * High season, by date: the school and public holidays that fill hotels in
 * Mexico, plus the two that fill them everywhere (Christmas to New Year and
 * Holy Week). The single source for the calendars, the rates grid and the
 * price suggestions.
 *
 * Every year has an answer from the rules below. What no rule can tell (when
 * schools really close) comes from the official school calendar, which the
 * server reads once a year (setSchoolYears), and then wins.
 */
export interface Season {
  /** Spanish name, a key for t(). */
  name: string;
  start: string;
  /** Last night of the season (included). */
  end: string;
  /** "peak": the dearest weeks of the year; "high": the rest of high season. */
  level: "peak" | "high";
}


let schools = new Map<number, SchoolYear>();
const years = new Map<string, Season[]>();
/** The official school years known. True when they change something. */
export function setSchoolYears(list: unknown): boolean {
  const next = new Map((Array.isArray(list) ? list : []).flatMap((raw) => {
    const year = checkSchoolYear(raw);
    return year ? [[year.cycle, year] as const] : [];
  }));
  if (JSON.stringify([...next]) === JSON.stringify([...schools])) return false;
  schools = next;
  years.clear();
  return true;
}

const weekday = (d: string) => new Date(d).getUTCDay();
const isWeekend = (d: string) => weekday(d) === 0 || weekday(d) === 6;

/**
 * The nights around a holiday: every night before another free day. Thursdays
 * take their Friday and Tuesdays their Monday, as people do; a school day off
 * next to it makes it longer. Null when fewer than `min` free days meet.
 */
function longWeekend(day: string, free: (d: string) => boolean, min: number) {
  let from = day,
    to = day;
  if (weekday(day) === 4) to = addDays(day, 1);
  if (weekday(day) === 2) from = addDays(day, -1);
  let days = from === to ? 1 : 2;
  for (; days < 6 && free(addDays(from, -1)); days++) from = addDays(from, -1);
  for (; days < 6 && free(addDays(to, 1)); days++) to = addDays(to, 1);
  return days < min ? null : { start: addDays(from, -1), end: addDays(to, -1) };
}

/** Seasons that start in a year, in order. */
function seasonsOf(y: number, mexico: boolean) {
  const key = `${y}${mexico}`;
  const known = years.get(key);
  if (known) return known;
  // January to July belong to the school year that began the autumn before.
  const before = mexico ? schools.get(y - 1) : undefined;
  const after = mexico ? schools.get(y) : undefined;
  const closed = new Set([...(before?.off ?? []), ...(after?.off ?? [])]);
  const free = (d: string) => isWeekend(d) || closed.has(d);
  /** From the night of the last school day to the one before the trip home. */
  const holidays = (from: string, back: string) => {
    let last = addDays(from, -1);
    for (let i = 0; i < 4 && free(last); i++) last = addDays(last, -1);
    return { start: last, end: addDays(back, -2) };
  };
  const sunday = easter(y);
  const list: Season[] = [
    // Without the official dates: both school weeks, from the Friday before Palm Sunday.
    { name: "Semana Santa y Pascua", ...(before ? holidays(before.easter.from, before.easter.back) : { start: addDays(sunday, -9), end: addDays(sunday, 6) }), level: "peak" },
    { name: "Navidad y Año Nuevo", ...(after ? holidays(after.winter.from, after.winter.back) : { start: iso(y, 12, 18), end: iso(y + 1, 1, 5) }), level: "peak" },
  ];
  if (mexico) {
    const add = (name: string, day: string, min = 3, always?: { start: string; end: string }) => {
      const found = longWeekend(day, free, min);
      const nights = found && always ? { start: found.start < always.start ? found.start : always.start, end: found.end > always.end ? found.end : always.end } : (found ?? always);
      if (nights) list.push({ name, ...nights, level: "high" });
    };
    add("Puente de la Constitución", constitutionDay(y));
    add("Puente de Benito Juárez", juarezDay(y));
    // Only when it makes a long weekend.
    add("Puente del Día del Trabajo", iso(y, 5, 1));
    // These two fill hotels whatever day they fall on.
    add("Fiestas patrias", iso(y, 9, 16), 2, { start: iso(y, 9, 15), end: iso(y, 9, 15) });
    add("Día de Muertos", iso(y, 11, 2), 2, { start: iso(y, 10, 31), end: iso(y, 11, 1) });
    add("Puente de la Revolución", revolutionDay(y));
    // Classes usually begin on the last Monday of August (or September 1).
    const late = iso(y, 8, 26);
    const classes = after?.start ?? addDays(late, (8 - weekday(late)) % 7);
    list.push({ name: "Vacaciones de verano", start: before?.end ?? iso(y, 7, 10), end: addDays(classes, -2), level: "high" });
  }
  list.sort((a, b) => a.start.localeCompare(b.start));
  years.set(key, list);
  return list;
}
const isMexico = (country?: string) => !country || country.trim().toUpperCase() === "MX";

/** The season of a night; the most important one when two meet. */
export function seasonOn(date: string, country?: string): Season | null {
  const y = Number(date.slice(0, 4));
  let found: Season | null = null;
  for (const s of [...seasonsOf(y - 1, isMexico(country)), ...seasonsOf(y, isMexico(country))])
    if (s.start <= date && date <= s.end && (!found || (s.level === "peak" && found.level !== "peak"))) found = s;
  return found;
}

/** Seasons with at least one night in [start, end), in order. */
export function seasonsBetween(start: string, end: string, country?: string): Season[] {
  const out: Season[] = [];
  for (let y = Number(start.slice(0, 4)) - 1; y <= Number(end.slice(0, 4)); y++)
    out.push(...seasonsOf(y, isMexico(country)).filter((s) => s.start < end && s.end >= start));
  return out;
}
