import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import { checkSchoolYear } from "@/cala/domain/calendar/school-year";
import { readOfficial } from "@/lib/cala/seasons";
import { easter, seasonOn, seasonsBetween, setSchoolYears } from "@/cala/domain/calendar/seasons";
import { bulkDates, bulkPrice } from "@/cala/domain/inventory/bulk-price";
import { englishCatalog } from "@/cala/lib/i18n-english";

test("Easter and the long weekends fall on their real dates", () => {
  expect([2025, 2026, 2027, 2028, 2030, 2038].map(easter)).toEqual(["2025-04-20", "2026-04-05", "2027-03-28", "2028-04-16", "2030-04-21", "2038-04-25"]);
  const of = (name: string, y: number) => seasonsBetween(`${y}-01-01`, `${y + 1}-01-01`, "MX").find((s) => s.name === name);
  // Mondays off: Feb 1, Mar 15 and Nov 15, 2027. The nights before them are the season.
  expect(of("Puente de la Constitución", 2027)).toMatchObject({ start: "2027-01-29", end: "2027-01-31" });
  expect(of("Puente de Benito Juárez", 2027)).toMatchObject({ start: "2027-03-12", end: "2027-03-14" });
  expect(of("Puente de la Revolución", 2026)).toMatchObject({ start: "2026-11-13", end: "2026-11-15" });
});

test("a night knows its season, across New Year and at both ends", () => {
  expect(seasonOn("2026-12-17")).toBeNull();
  for (const d of ["2026-12-18", "2026-12-31", "2027-01-01", "2027-01-05"]) expect(seasonOn(d)).toMatchObject({ name: "Navidad y Año Nuevo", level: "peak" });
  expect(seasonOn("2027-01-06")).toBeNull();
  expect(seasonOn("2027-03-19", "MX")?.name).toBe("Semana Santa y Pascua");
  expect(seasonOn("2027-04-03", "MX")?.name).toBe("Semana Santa y Pascua");
  expect(seasonOn("2027-04-04", "MX")).toBeNull();
  expect(seasonOn("2027-07-20", "MX")?.name).toBe("Vacaciones de verano");
  // Mexico's holidays are not another country's.
  expect(seasonOn("2027-07-20", "ES")).toBeNull();
  expect(seasonOn("2026-12-25", "ES")?.level).toBe("peak");
});

test("seasons in a range: ordered, with the one already running", () => {
  expect(seasonsBetween("2027-01-02", "2027-04-01", "MX").map((s) => s.name)).toEqual(["Navidad y Año Nuevo", "Puente de la Constitución", "Puente de Benito Juárez", "Semana Santa y Pascua"]);
  expect(seasonsBetween("2027-01-07", "2027-01-20", "MX")).toEqual([]);
  for (const s of seasonsBetween("2026-01-01", "2028-01-01", "MX")) expect(englishCatalog[s.name]).toBeTruthy();
});

test("bulk price: percentage, amount, fixed, rounding and impossible results", () => {
  expect(bulkPrice(240000, { mode: "up", value: 1500, percent: true, roundingMinor: 1000 })).toBe(276000);
  expect(bulkPrice(233300, { mode: "down", value: 1000, percent: true, roundingMinor: 1000 })).toBe(210000);
  expect(bulkPrice(233333, { mode: "up", value: 1000, percent: true, roundingMinor: 1 })).toBe(256666);
  expect(bulkPrice(240000, { mode: "down", value: 20000, percent: false, roundingMinor: 1000 })).toBe(220000);
  expect(bulkPrice(240000, { mode: "set", value: 199950, percent: false, roundingMinor: 1000 })).toBe(199950);
  expect(bulkPrice(10000, { mode: "down", value: 20000, percent: false, roundingMinor: 1 })).toBeNull();
  expect(bulkPrice(240000, { mode: "up", value: 0, percent: true, roundingMinor: 1 })).toBeNull();
});

test("bulk dates: both ends included, only the chosen weekdays", () => {
  expect(bulkDates("2026-12-18", "2026-12-27", new Set([5, 6]))).toEqual(["2026-12-18", "2026-12-19", "2026-12-25", "2026-12-26"]);
  expect(bulkDates("2026-12-18", "2026-12-18", new Set([5]))).toEqual(["2026-12-18"]);
  expect(bulkDates("2026-12-19", "2026-12-18", new Set([5, 6]))).toEqual([]);
  expect(bulkDates("2026-02-30", "2026-03-02", new Set([0, 1]))).toEqual([]);
});

const of = (y: number, name: string) => seasonsBetween(`${y}-01-01`, `${y + 1}-01-01`, "MX").find((s) => s.name === name && s.start.startsWith(String(y)));
const nights = (y: number, name: string) => {
  const s = of(y, name);
  return s ? [s.start, s.end] : null;
};

describe("holidays that move: how the long weekend falls", () => {
  test("September 16, November 2 and May 1 on each kind of weekday", () => {
    // Wednesday: only the eve. Thursday: until Saturday night. Monday: from Friday.
    expect(nights(2026, "Fiestas patrias")).toEqual(["2026-09-15", "2026-09-15"]);
    expect(nights(2027, "Fiestas patrias")).toEqual(["2027-09-15", "2027-09-18"]);
    expect(nights(2030, "Fiestas patrias")).toEqual(["2030-09-13", "2030-09-15"]);
    // Tuesday: people take the Monday too.
    expect(nights(2027, "Día de Muertos")).toEqual(["2027-10-29", "2027-11-01"]);
    expect(nights(2026, "Día de Muertos")).toEqual(["2026-10-30", "2026-11-01"]);
    // Friday makes a long weekend; a Saturday or a Wednesday does not.
    expect(nights(2026, "Puente del Día del Trabajo")).toEqual(["2026-04-30", "2026-05-02"]);
    expect(nights(2027, "Puente del Día del Trabajo")).toBeNull();
    expect(nights(2030, "Puente del Día del Trabajo")).toBeNull();
  });
  test("summer ends the Saturday before the last Monday of August", () => {
    expect(nights(2026, "Vacaciones de verano")).toEqual(["2026-07-10", "2026-08-29"]);
    expect(nights(2025, "Vacaciones de verano")).toEqual(["2025-07-10", "2025-08-30"]);
  });
});

describe("the official school calendar", () => {
  const html = readFileSync("tests/cala/fixtures/sep-2026-2027.html", "utf8");
  const year = readOfficial(html, 2026)!;
  afterEach(() => void setSchoolYears([]));

  test("the page is read day by day", () => {
    expect(year).toEqual({
      cycle: 2026,
      start: "2026-08-31",
      end: "2027-07-09",
      winter: { from: "2026-12-21", back: "2027-01-07" },
      easter: { from: "2027-03-22", back: "2027-04-05" },
      off: expect.arrayContaining(["2026-09-16", "2026-10-30", "2026-11-02", "2026-11-13", "2026-11-16", "2027-01-29", "2027-02-01", "2027-03-15", "2027-04-30", "2027-05-05"]),
    });
    expect(year.off).not.toContain("2026-12-25");
  });

  test("its dates win over the rules, in their school year only", () => {
    expect(setSchoolYears([year])).toBe(true);
    expect(setSchoolYears([year])).toBe(false);
    expect(nights(2026, "Navidad y Año Nuevo")).toEqual(["2026-12-18", "2027-01-05"]);
    expect(nights(2027, "Semana Santa y Pascua")).toEqual(["2027-03-19", "2027-04-03"]);
    expect(nights(2027, "Vacaciones de verano")).toEqual(["2027-07-09", "2027-08-28"]);
    // A school day off next to the holiday makes it longer.
    expect(nights(2027, "Puente de la Constitución")).toEqual(["2027-01-28", "2027-01-31"]);
    expect(nights(2027, "Puente de Benito Juárez")).toEqual(["2027-03-12", "2027-03-14"]);
    expect(nights(2027, "Puente del Día del Trabajo")).toEqual(["2027-04-29", "2027-05-01"]);
    expect(nights(2026, "Puente de la Revolución")).toEqual(["2026-11-12", "2026-11-15"]);
    // Other years and other countries keep the rules.
    expect(nights(2028, "Semana Santa y Pascua")).toEqual(["2028-04-07", "2028-04-22"]);
    expect(seasonOn("2027-07-09", "ES")).toBeNull();
  });

  test("a calendar that is misread, changed or of another year never gets in", () => {
    expect(readOfficial(html, 2027)).toBeNull();
    expect(readOfficial(html.replaceAll("vacaciones", "asueto"), 2026)).toBeNull();
    expect(readOfficial("<main>Lo sentimos</main>", 2026)).toBeNull();
    const bad = [
      { ...year, cycle: 2027 },
      { ...year, winter: { from: "2026-12-01", back: "2027-01-07" } },
      { ...year, easter: { from: "2027-03-29", back: "2027-03-27" } },
      { ...year, end: "2027-02-30" },
      { ...year, off: year.off.filter((d) => d !== "2027-02-01") },
      { ...year, off: "todos" },
      {},
      null,
    ];
    for (const b of bad) expect(checkSchoolYear(b)).toBeNull();
    expect(setSchoolYears(bad)).toBe(false);
  });
});
