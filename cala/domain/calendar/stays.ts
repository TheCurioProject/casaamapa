import type { InventoryBlock, Reservation, Snapshot } from "../model";
import { addDays } from "../shared/dates";

/**
 * Every stay the calendar shows: CALA's own reservations plus what arrives from
 * the connected calendars (Airbnb, Booking.com, Google Calendar…), which is
 * stored as blocks marked `otaImport`. Blocks made by hand (maintenance, owner
 * use) are not stays. Screens that count or list guests start here, so they
 * always agree with the calendar.
 */
export interface CalendarStay {
  id: string;
  propertyId: string;
  unitId: string | null;
  arrival: string;
  departure: string;
  /** Set for CALA's own reservations. */
  reservation?: Reservation;
  /** Set for stays imported from a channel: no price, guests or status. */
  block?: InventoryBlock;
}
type StayData = Pick<Snapshot, "reservations" | "blocks" | "units">;

export const isImportedStay = (b: InventoryBlock) => b.active && Boolean(b.otaImport);
/** The import writes "Airbnb · reserva externa": the channel goes first. */
export const importedChannel = (b: Pick<InventoryBlock, "reason">) => b.reason.split(" · ")[0];

export const reservationStay = (r: Reservation): CalendarStay => ({
  id: r.id,
  propertyId: r.propertyId,
  unitId: r.unitId,
  arrival: r.arrival,
  departure: r.departure,
  reservation: r,
});

/** Imported stays of a property, on units the calendar still shows. */
export function importedStays(data: Pick<StayData, "blocks" | "units">, propertyId: string): CalendarStay[] {
  const units = new Set(data.units.filter((u) => u.active).map((u) => u.id));
  return data.blocks
    .filter((b) => b.propertyId === propertyId && isImportedStay(b) && units.has(b.unitId))
    .map((b) => ({
      id: b.id,
      propertyId: b.propertyId,
      unitId: b.unitId,
      arrival: b.arrival,
      departure: b.departure,
      block: b,
    }));
}

const ACTIVE = ["pending", "confirmed", "checked_in"];
export const UPCOMING_DAYS = 7;

/** Who arrives, who is in and who leaves, read from the calendar's dates. */
export function dailyStays(data: StayData, propertyId: string, today: string, days = UPCOMING_DAYS) {
  const imported = importedStays(data, propertyId);
  const own = data.reservations.filter((r) => r.propertyId === propertyId);
  const active = [...own.filter((r) => ACTIVE.includes(r.status)).map(reservationStay), ...imported];
  // Someone who already checked out today still counts as one of today's departures.
  const leaving = [
    ...active,
    ...own.filter((r) => r.status === "checked_out" && r.departure === today).map(reservationStay),
  ];
  const until = addDays(today, days);
  const byArrival = (a: CalendarStay, b: CalendarStay) => a.arrival.localeCompare(b.arrival);
  const byDeparture = (a: CalendarStay, b: CalendarStay) => a.departure.localeCompare(b.departure);
  return {
    /** Today and the next `days` days. */
    arriving: active.filter((s) => s.arrival >= today && s.arrival <= until).sort(byArrival),
    leaving: leaving.filter((s) => s.departure >= today && s.departure <= until).sort(byDeparture),
    inHouse: active.filter((s) => s.arrival <= today && s.departure > today).sort(byDeparture),
    arrivalsToday: active.filter((s) => s.arrival === today),
    departuresToday: leaving.filter((s) => s.departure === today),
  };
}
