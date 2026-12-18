import { describe, expect, test } from "vitest";
import { seedState } from "../fixtures/seed";
import { dailyStays, importedStays } from "@/cala/domain/calendar/stays";
import { performance } from "@/cala/domain/analytics/performance";
import { financeOverview } from "@/cala/domain/analytics/finance";
import { addDays } from "@/cala/domain/shared/dates";

const today = "2027-03-10";
const property = "property-hotel";
function setup() {
  const s = seedState();
  const base = s.reservations.find((r) => r.propertyId === property)!;
  s.reservations = [];
  s.folioItems = [];
  s.payments = [];
  const units = s.units.filter(
    (u) => u.propertyId === property && u.active && !u.parentUnitId && !s.units.some((x) => x.parentUnitId === u.id),
  );
  const block = (id: string, unit: number, from: number, to: number, reason = "Airbnb · reserva externa", otaImport = true) => ({
    id,
    propertyId: property,
    unitId: units[unit].id,
    arrival: addDays(today, from),
    departure: addDays(today, to),
    reason,
    otaImport: otaImport || undefined,
    active: true,
  });
  s.blocks = [];
  return { s, base, units, block };
}
const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe("calendar stays", () => {
  test("arrivals, departures and in house include connected calendars, never manual or released blocks", () => {
    const { s, base, units, block } = setup();
    s.blocks = [
      block("in", 0, -1, 1),
      block("next", 0, 1, 3, "Google Calendar · bloqueo por etiqueta"),
      block("far", 0, 20, 22),
      block("repair", 1, -1, 2, "Mantenimiento", false),
      { ...block("released", 1, 0, 2), active: false },
    ];
    s.reservations = [
      { ...base, id: "own", unitId: units[1].id, arrival: today, departure: addDays(today, 2), status: "confirmed" },
      { ...base, id: "left", unitId: units[1].id, arrival: addDays(today, -2), departure: today, status: "checked_out" },
      { ...base, id: "gone", unitId: units[1].id, arrival: today, departure: addDays(today, 2), status: "cancelled" },
    ];
    const d = dailyStays(s, property, today);
    expect(ids(d.arriving)).toEqual(["own", "next"]);
    expect(ids(d.arrivalsToday)).toEqual(["own"]);
    expect(ids(d.inHouse)).toEqual(["in", "own"]);
    expect(ids(d.leaving)).toEqual(["left", "in", "own", "next"]);
    expect(ids(d.departuresToday)).toEqual(["left"]);
    s.units = s.units.map((u) => (u.id === units[0].id ? { ...u, active: false } : u));
    expect(importedStays(s, property)).toEqual([]);
  });

  test("statistics count imported nights as occupied, without diluting ADR", () => {
    const { s, base, units, block } = setup();
    s.reservations = [{ ...base, id: "own", unitId: units[0].id, arrival: today, departure: addDays(today, 2), status: "confirmed", totalMinor: 20000 }];
    s.blocks = [block("a", 1, 0, 2), block("m", 1, 2, 3, "Mantenimiento", false)];
    const range = { start: today, end: addDays(today, 3) };
    const p = performance(s, { propertyId: property, ...range });
    expect(p.days.map((d) => [d.occupied, d.unpriced, d.blocked])).toEqual([[2, 1, 0], [2, 1, 0], [0, 0, 1]]);
    expect(p.adrMinor).toBe(10000);
    expect(p.bookings).toBe(2);
    expect(p.channels).toContainEqual({ source: "Airbnb", bookings: 1, revenueMinor: 0, nights: 2 });
    const f = financeOverview(s, { propertyIds: [property], ...range, granularity: "month" });
    expect(f.totals).toMatchObject({ bookings: 2, importedBookings: 1, nights: 4, pricedNights: 2, adrMinor: 10000, revenueMinor: 20000 });
    expect(f.totals.occupancy).toBeCloseTo(4 / p.capacity);
  });

  test("the same night is never counted twice", () => {
    const { s, base, units, block } = setup();
    s.reservations = [{ ...base, unitId: units[0].id, arrival: today, departure: addDays(today, 1), status: "confirmed" }];
    s.blocks = [block("a", 0, 0, 1), block("b", 0, 0, 1, "Google Calendar · bloqueo por etiqueta")];
    expect(performance(s, { propertyId: property, start: today, end: addDays(today, 1) }).sold).toBe(1);
  });
});

// Casa Amapa marks imported stays from the reason the calendar importer writes.
test("Casa Amapa reads imported stays from the block's reason", async () => {
  const { blockSource } = await import("@/cala/domain/inventory/block-source");
  expect(blockSource({ reason: "Airbnb · reserva externa" }).external).toBe(true);
  expect(blockSource({ reason: "Airbnb · fechas no disponibles" }).external).toBe(true);
  expect(blockSource({ reason: "Calendario externo · reserva externa" }).external).toBe(true);
  expect(blockSource({ reason: "Hijo" }).external).toBe(false);
  expect(blockSource({ reason: "Retiro · Yoga" }).external).toBe(false);
});
