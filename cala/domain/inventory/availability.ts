import type { Reservation, State } from "../model";
import { nights, overlaps } from "../shared/dates";
import { invariant } from "../shared/errors";
export type InventoryState = Pick<
  State,
  "units" | "blocks" | "reservations" | "inventoryTypes" | "properties"
>;
export const consuming = (r: Reservation) =>
  ["pending", "confirmed", "checked_in", "checked_out"].includes(r.status);
export function resources(s: InventoryState, unitId: string): Set<string> {
  const children = s.units.filter((u) => u.parentUnitId === unitId && u.active);
  return new Set(
    children.length
      ? children.flatMap((u) => [...resources(s, u.id)])
      : [unitId],
  );
}
export function unitsConflict(s: InventoryState, a: string, b: string) {
  const left = resources(s, a);
  return [...resources(s, b)].some((id) => left.has(id));
}
export function unitAvailable(
  s: InventoryState,
  unitId: string,
  arrival: string,
  departure: string,
  excludeId?: string,
) {
  return (
    !s.blocks.some(
      (b) =>
        b.active &&
        overlaps(arrival, departure, b.arrival, b.departure) &&
        unitsConflict(s, unitId, b.unitId),
    ) &&
    !s.reservations.some(
      (r) =>
        r.id !== excludeId &&
        r.unitId &&
        consuming(r) &&
        overlaps(arrival, departure, r.arrival, r.departure) &&
        unitsConflict(s, unitId, r.unitId),
    )
  );
}
export function availability(
  s: InventoryState,
  inventoryTypeId: string,
  arrival: string,
  departure: string,
  excludeId?: string,
) {
  const days = nights(arrival, departure);
  const type = s.inventoryTypes.find(
    (t) => t.id === inventoryTypeId && t.active,
  );
  invariant(
    type,
    "INVENTORY_NOT_FOUND",
    "Selecciona un tipo de inventario válido.",
  );
  const p = s.properties.find((p) => p.id === type.propertyId)!;
  const units = s.units.filter(
    (u) => u.inventoryTypeId === inventoryTypeId && u.active,
  );
  const availableUnits = units.filter((u) =>
    unitAvailable(s, u.id, arrival, departure, excludeId),
  );
  const daily = days.map((date) => {
    const next = new Date(Date.parse(date) + 86400000)
      .toISOString()
      .slice(0, 10);
    const free = units.filter((u) =>
      unitAvailable(s, u.id, date, next, excludeId),
    ).length;
    const unassigned = s.reservations.filter(
      (r) =>
        r.id !== excludeId &&
        r.inventoryTypeId === inventoryTypeId &&
        !r.unitId &&
        consuming(r) &&
        overlaps(date, next, r.arrival, r.departure),
    ).length;
    return {
      date,
      capacity: units.length,
      available: free - unassigned + p.allowedOverbooking,
    };
  });
  return {
    units: availableUnits,
    daily,
    available: Math.min(...daily.map((d) => d.available)),
  };
}
/**
 * Nights a stay needs that it doesn't hold yet. While it stays in the same room
 * (or type) its own nights are never asked for again: a connected calendar often
 * brings the same stay back as a block. Same rule as pms_save_reservation.
 */
export function addedNights(
  old: StaySpot | undefined,
  next: StaySpot,
): { arrival: string; departure: string }[] {
  if (
    !old ||
    old.inventoryTypeId !== next.inventoryTypeId ||
    old.unitId !== next.unitId ||
    !overlaps(old.arrival, old.departure, next.arrival, next.departure)
  )
    return [{ arrival: next.arrival, departure: next.departure }];
  return [
    { arrival: next.arrival, departure: old.arrival },
    { arrival: old.departure, departure: next.departure },
  ].filter((x) => x.departure > x.arrival);
}
export type StaySpot = Pick<
  Reservation,
  "inventoryTypeId" | "unitId" | "arrival" | "departure"
>;
/** `old`: the stay as saved, when it is being edited. */
export function assertInventory(
  s: InventoryState,
  r: Reservation,
  old?: Reservation,
) {
  nights(r.arrival, r.departure);
  const held = old && consuming(old) ? old : undefined;
  const pending = addedNights(held, r);

  const type = s.inventoryTypes.find(
    (t) =>
      t.id === r.inventoryTypeId && t.propertyId === r.propertyId && t.active,
  );
  invariant(
    type,
    "INVALID_INVENTORY",
    "El inventario no pertenece a esta propiedad.",
  );
  invariant(
    r.adults + r.children <= type.maxOccupancy ||
      (held &&
        held.inventoryTypeId === r.inventoryTypeId &&
        r.adults + r.children <= held.adults + held.children),
    "OCCUPANCY",
    "La ocupación supera la capacidad.",
  );
  if (r.unitId && r.unitId !== held?.unitId)
    invariant(
      s.units.some(
        (u) =>
          u.id === r.unitId &&
          u.propertyId === r.propertyId &&
          u.inventoryTypeId === type.id &&
          u.active,
      ),
      "INVALID_UNIT",
      "La unidad no pertenece al inventario seleccionado.",
    );
  if (!consuming(r)) return;
  invariant(
    r.unitId ||
      !s.units.some(
        (u) =>
          u.inventoryTypeId === type.id &&
          (u.parentUnitId ||
            s.units.some((child) => child.parentUnitId === u.id)),
      ),
    "COMPOSITE_UNIT_REQUIRED",
    "Asigna una unidad para reservar inventario compuesto de habitaciones y camas.",
  );
  for (const { arrival, departure } of pending) {
    invariant(
      availability(s, type.id, arrival, departure, r.id).available > 0,
      "NO_AVAILABILITY",
      "No hay disponibilidad para todas las noches de la estancia.",
      409,
    );
    if (r.unitId)
      invariant(
        unitAvailable(s, r.unitId, arrival, departure, r.id),
        "UNIT_CONFLICT",
        "La unidad o uno de sus espacios relacionados ya está ocupado o bloqueado.",
        409,
      );
  }
}
