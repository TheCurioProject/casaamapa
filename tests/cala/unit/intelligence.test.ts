import { test, expect } from "vitest";
import { seedState } from "../fixtures/seed";
import { addDays } from "@/cala/domain/shared/dates";
import type { Reservation } from "@/cala/domain/model";
import {
  bookingCurve,
  defaultRule,
  delta,
  effectiveLimits,
  forecast,
  suggestPrices,
  yearOverYear,
  type PricingRule,
} from "@/cala/domain/analytics/intelligence";

// CALA Intelligence: the hotel of the demo has 8 "Suite Jardín" at $2,400.
const P = "property-hotel",
  T = "type-hotel",
  PLAN = "plan-hotel";
const today = "2027-03-10";
function state() {
  const s = seedState();
  s.reservations = s.reservations.filter((r) => r.propertyId !== P);
  s.blocks = [];
  s.rateDays = [];
  s.marketObservations = [];
  return s;
}
let n = 0;
function stay(s: ReturnType<typeof state>, unit: number, arrival: string, departure: string, bookedOn: string, status: Reservation["status"] = "confirmed") {
  const nightsCount = Math.round((Date.parse(departure) - Date.parse(arrival)) / 86400000);
  s.reservations.push({
    ...seedState().reservations[0],
    id: `r-${++n}`,
    propertyId: P,
    inventoryTypeId: T,
    unitId: `unit-hotel-${unit}`,
    ratePlanId: PLAN,
    arrival,
    departure,
    status,
    totalMinor: nightsCount * 240000,
    createdAt: `${bookedOn}T18:00:00.000Z`,
  });
}
const sell = (s: ReturnType<typeof state>, date: string, rooms: number, bookedOn = addDays(today, -5)) => {
  for (let u = 1; u <= rooms; u++) stay(s, u, date, addDays(date, 1), bookedOn);
};
const find = (list: ReturnType<typeof suggestPrices>, date: string) => list.find((x) => x.date === date);
const suggest = (s: ReturnType<typeof state>, rules: PricingRule[] = [], days = 60) => suggestPrices(s, { propertyId: P, ratePlanId: PLAN, today, days, rules });

test("default limits follow the base rate and the currency", () => {
  const rule = defaultRule({ id: T, baseRateMinor: 240000 }, "MXN");
  expect(rule).toMatchObject({ floorMinor: null, ceilingMinor: null, maxStepBps: 2000, roundingMinor: 1000, style: "balanced", version: 0 });
  expect(effectiveLimits(rule, 240000)).toEqual({ floor: 168000, ceiling: 384000 });
  expect(defaultRule({ id: T, baseRateMinor: 10000 }, "USD").roundingMinor).toBe(100);
  expect(effectiveLimits({ ...rule, floorMinor: 200000, ceilingMinor: 250000 }, 240000)).toEqual({ floor: 200000, ceiling: 250000 });
});

test("almost full soon: raise; empty tomorrow: lower; empty far away: never lower", () => {
  const s = state();
  sell(s, addDays(today, 6), 7);
  const list = suggest(s);
  const full = find(list, addDays(today, 6))!;
  expect(full.suggestedMinor).toBeGreaterThan(240000);
  expect(full.sold).toBe(7);
  expect(full.capacity).toBe(8);
  expect(full.reasons[0]).toEqual({ text: "Vendiste {sold} de {capacity} y faltan {days} días.", values: { sold: 7, capacity: 8, days: 6 } });
  expect(full.suggestedMinor % 1000).toBe(0);
  // Tomorrow, not the day after: that one is already the Benito Juárez weekend.
  const soon = find(list, addDays(today, 1))!;
  expect(soon.suggestedMinor).toBeLessThan(240000);
  expect(soon.changeBps).toBeLessThan(0);
  expect(soon.confidence).toBe("low");
  // Far dates still have time: nothing is lowered 46+ days ahead.
  expect(list.filter((x) => x.date >= addDays(today, 46) && x.changeBps < 0)).toEqual([]);
  // Never a past night, sorted by date.
  expect(list.every((x) => x.date >= today)).toBe(true);
  expect(list.map((x) => x.date)).toEqual([...list.map((x) => x.date)].sort());
});

test("sold-out and closed nights are left alone; the current price and its version come from the rate plan", () => {
  const s = state();
  sell(s, addDays(today, 3), 8);
  sell(s, addDays(today, 4), 7);
  s.rateDays.push(
    { propertyId: P, ratePlanId: PLAN, inventoryTypeId: T, date: addDays(today, 4), amountMinor: 300000, minStay: 1, maxStay: null, closed: false, cta: false, ctd: false, version: 4 } as never,
    { propertyId: P, ratePlanId: PLAN, inventoryTypeId: T, date: addDays(today, 2), amountMinor: 240000, minStay: 1, maxStay: null, closed: true, cta: false, ctd: false, version: 2 } as never,
  );
  const list = suggest(s);
  expect(find(list, addDays(today, 3))).toBeUndefined();
  expect(find(list, addDays(today, 2))).toBeUndefined();
  expect(find(list, addDays(today, 4))).toMatchObject({ currentMinor: 300000, version: 4 });
  // Another rate plan's prices are not this plan's.
  expect(suggestPrices(s, { propertyId: P, ratePlanId: "", today, days: 30, rules: [] })).toEqual([]);
});

test("the hotel's floor, ceiling, largest step and rounding always win", () => {
  const s = state();
  sell(s, addDays(today, 5), 8 - 1);
  sell(s, addDays(today, 1), 0);
  const rule: PricingRule = { inventoryTypeId: T, floorMinor: 230000, ceilingMinor: 250000, maxStepBps: 500, roundingMinor: 5000, style: "dynamic", version: 3 };
  const list = suggest(s, [rule]);
  for (const x of list) {
    expect(x.suggestedMinor).toBeGreaterThanOrEqual(230000);
    expect(x.suggestedMinor).toBeLessThanOrEqual(250000);
    expect(x.suggestedMinor % 5000).toBe(0);
  }
  // At most 5 % ($2,520), then the $2,500 ceiling, already a multiple of $50.
  expect(find(list, addDays(today, 5))).toMatchObject({ suggestedMinor: 250000 });
  expect(find(list, addDays(today, 5))!.reasons.some((r) => r.text.startsWith("Limitado a"))).toBe(true);
  // A price already below the floor is brought up even with nothing sold.
  s.rateDays.push({ propertyId: P, ratePlanId: PLAN, inventoryTypeId: T, date: addDays(today, 50), amountMinor: 150000, minStay: 1, maxStay: null, closed: false, cta: false, ctd: false, version: 1 } as never);
  const low = find(suggest(s, [{ ...rule, maxStepBps: 5000 }]), addDays(today, 50))!;
  expect(low.suggestedMinor).toBeGreaterThanOrEqual(230000);
  expect(low.reasons.some((r) => r.text.includes("por debajo del mínimo"))).toBe(true);
});

test("the booking curve is learned from the hotel's own stays", () => {
  const s = state();
  // 200 past nights (enough to trust them fully), all booked exactly 30 days before.
  for (let i = 0; i < 200; i++) {
    const night = addDays(today, -250 + i);
    stay(s, (i % 8) + 1, night, addDays(night, 1), addDays(night, -30));
  }
  const curve = bookingCurve(s, P, today);
  expect(curve.nights).toBe(200);
  expect(curve.own).toBe(true);
  expect(curve.share(30)).toBe(1);
  expect(curve.share(31)).toBe(0);
  // With fewer nights, a mix with the typical curve.
  const few = state();
  for (let i = 0; i < 20; i++) stay(few, 1, addDays(today, -40 - i), addDays(today, -39 - i), addDays(today, -70 - i));
  expect(bookingCurve(few, P, today)).toMatchObject({ nights: 20, own: false });
  expect(bookingCurve(few, P, today).share(31)).toBeGreaterThan(0.3);
  // With no stays, the typical curve.
  const empty = bookingCurve(state(), P, today);
  expect(empty).toMatchObject({ nights: 0, own: false });
  expect(empty.share(0)).toBe(1);
  expect(empty.share(7)).toBeCloseTo(0.8);
  expect(empty.share(400)).toBe(0);
});

test("last year's same weekday is part of the reason and of the expectation", () => {
  const s = state();
  const target = addDays(today, 20);
  // A year ago (same weekday) this night was full.
  sell(s, addDays(target, -364), 8, addDays(target, -400));
  const x = find(suggest(s), target);
  expect(x?.reasons.some((r) => r.text.startsWith("Hace un año") && r.values?.occupancy === 100)).toBe(true);
  expect(x!.expectedOccupancy).toBeGreaterThan(0);
});

test("a recent market sample nudges the price and is shown as money", () => {
  const s = state();
  const night = addDays(today, 7);
  sell(s, night, 6);
  s.marketObservations.push({ propertyId: P, date: night, observedOn: addDays(today, -2), source: "csv", market: "Oaxaca", currency: "MXN", adrMinor: 360000, occupancyBps: 8000, sampleSize: 20 } as never);
  const x = find(suggest(s), night)!;
  expect(x.reasons.find((r) => r.text.includes("muestra de mercado"))?.values).toEqual({ marketMinor: 360000 });
  expect(x.suggestedMinor).toBeGreaterThan(240000);
});

test("forecast: what is on the books plus what usually still arrives", () => {
  const s = state();
  sell(s, today, 4);
  s.rateDays.push({ propertyId: P, ratePlanId: PLAN, inventoryTypeId: T, date: addDays(today, 1), amountMinor: 300000, minStay: 1, maxStay: null, closed: false, cta: false, ctd: false, version: 1 } as never);
  const { weeks, ownCurve } = forecast(s, { propertyId: P, ratePlanId: PLAN, today, weeks: 4 });
  expect(weeks).toHaveLength(4);
  expect(ownCurve).toBe(false);
  expect(weeks[0]).toMatchObject({ start: today, end: addDays(today, 7), capacity: 56, soldNights: 4, soldRevenueMinor: 960000 });
  expect(weeks[0].expectedNights).toBeGreaterThan(4);
  expect(weeks[0].expectedNights).toBeLessThanOrEqual(56);
  expect(weeks[0].expectedRevenueMinor).toBeGreaterThan(960000);
  // Further weeks have more time left to be booked, so more still arrives.
  expect(weeks[3].expectedNights - weeks[3].soldNights).toBeGreaterThan(weeks[0].expectedNights - weeks[0].soldNights);
  for (const w of weeks) expect(w.expectedNights).toBeLessThanOrEqual(w.capacity);
  expect(forecast(s, { propertyId: P, ratePlanId: PLAN, today, weeks: 99 }).weeks).toHaveLength(26);
});

test("year over year: each month against the same month, and the pace of months still to come", () => {
  const s = state();
  // Last year: March had 10 nights, April 6 (4 of them booked after "a year ago today").
  for (let i = 0; i < 10; i++) stay(s, 1, `2026-03-${String(i + 1).padStart(2, "0")}`, `2026-03-${String(i + 2).padStart(2, "0")}`, "2026-02-01");
  for (let i = 0; i < 6; i++) stay(s, 2, `2026-04-${String(i + 1).padStart(2, "0")}`, `2026-04-${String(i + 2).padStart(2, "0")}`, i < 2 ? "2026-02-01" : "2026-03-25");
  // A cancelled stay counts nowhere.
  stay(s, 3, "2026-04-10", "2026-04-15", "2026-02-01", "cancelled");
  // This year: 3 nights in March, 5 already booked for April.
  stay(s, 1, "2027-03-01", "2027-03-04", "2027-02-01");
  stay(s, 1, "2027-04-01", "2027-04-06", "2027-02-01");
  const yoy = yearOverYear(s, { propertyId: P, year: 2027, today });
  const mar = yoy.months[2],
    apr = yoy.months[3];
  expect(mar).toMatchObject({ month: 3, start: "2027-03-01", end: "2027-04-01", future: true });
  expect(mar.previous.nights).toBe(10);
  expect(mar.current.nights).toBe(3);
  expect(mar.current.capacity).toBe(31 * 8);
  expect(mar.previous.adrMinor).toBe(240000);
  expect(apr.previous.nights).toBe(6);
  expect(apr.pace!.nights).toBe(2);
  expect(apr.current.nights).toBe(5);
  expect(yoy.months[0].future).toBe(false);
  expect(yoy.months[0].pace).toBeNull();
  expect(yoy.year.previous.nights).toBe(16);
  // The hotel's first stay is March 2026: January and February had no data, not 0 %.
  expect(yoy.months[0]).toMatchObject({ previousKnown: false, previous: { occupancy: null, adrMinor: null } });
  expect(mar.previousKnown).toBe(true);
  expect(yoy.ytd!.current.nights).toBe(3);
  expect(yoy.ytd!.previous).toBeNull();
  // With stays from before last year began, year to date compares the same calendar days.
  stay(s, 4, "2025-12-20", "2025-12-21", "2025-12-01");
  const full = yearOverYear(s, { propertyId: P, year: 2027, today });
  expect(full.months[0].previousKnown).toBe(true);
  expect(full.months[0].previous.occupancy).toBe(0);
  expect(full.ytd!.previous!.nights).toBe(9);
  expect(delta(12, 10)).toBeCloseTo(0.2);
  expect(delta(5, 0)).toBeNull();
  expect(delta(null, 3)).toBeNull();
});

test("no English sentence of this screen is mangled again by the page translator's patterns", async () => {
  const { englishCatalog } = await import("@/cala/lib/i18n-english");
  const { catalog11 } = await import("@/cala/lib/i18n-catalog-11");
  const { catalog13 } = await import("@/cala/lib/i18n-catalog-13");
  const patterns = Object.keys(englishCatalog)
    .filter((key) => /\{\w+\}/.test(key))
    .map((key) => [key, new RegExp("^" + key.split(/(\{\w+\})/).map((p) => (/^\{\w+\}$/.test(p) ? "(.+?)" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("") + "$")] as const);
  const clashes = Object.entries({ ...catalog11, ...catalog13 }).flatMap(([source, english]) =>
    patterns.filter(([key, re]) => key !== source && re.test(english) && englishCatalog[key] !== english).map(([key]) => `${english} ⟵ ${key}`),
  );
  expect(clashes).toEqual([]);
});

test("high season raises towards its margin over the base rate, and stops there", () => {
  const s = state();
  const easter = "2027-03-25"; // 15 days ahead, nothing sold.
  const x = find(suggest(s), easter)!;
  expect(x.season).toBe("Semana Santa y Pascua");
  expect(x.reasons.some((r) => r.values?.season === "Semana Santa y Pascua")).toBe(true);
  // Peak is worth 30 % in the balanced style; one step moves at most 20 %.
  expect(x.suggestedMinor).toBe(288000);
  const price = (amountMinor: number) => {
    s.rateDays = [{ propertyId: P, ratePlanId: PLAN, inventoryTypeId: T, date: easter, amountMinor, minStay: 1, maxStay: null, closed: false, cta: false, ctd: false, version: 1 } as never];
    return find(suggest(s), easter);
  };
  expect(price(288000)!.suggestedMinor).toBe(312000);
  // Already there: the season does not keep asking, nor is it lowered.
  expect(price(312000)).toBeUndefined();
  // In season nothing is lowered, not even an empty night around the corner.
  const soon = suggestPrices(state(), { propertyId: P, ratePlanId: PLAN, today: "2027-03-23", days: 12, rules: [] });
  expect(soon.filter((n) => n.season && n.changeBps < 0)).toEqual([]);
  // Outside the season nothing is raised for it.
  expect(suggest(s).filter((n) => !n.season && n.changeBps > 0)).toEqual([]);
});
