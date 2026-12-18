"use client";
import { useWorkspace } from "@/cala/features/workspace/context";
import { addedNights, availability, consuming, unitAvailable } from "@/cala/domain/inventory/availability";
import type { Reservation } from "@/cala/domain/model";
import { money } from "@/cala/lib/format";
import { useI18n } from "@/cala/lib/i18n";

/**
 * Room and accommodation type of a stay: every room of the property, the taken
 * ones marked. Choosing a room sets its type; the type alone leaves it unassigned.
 */
export function RoomFields({
  typeId,
  unitId,
  arrival,
  departure,
  reservation,
  onChange,
}: {
  typeId: string;
  unitId: string;
  arrival: string;
  departure: string;
  /** The stay being edited: its own nights are not asked for again. */
  reservation?: Reservation;
  onChange: (next: { typeId: string; unitId: string }) => void;
}) {
  const { data } = useWorkspace();
  const { t } = useI18n();
  const currency = data.properties.find(
    (p) => p.id === data.currentPropertyId,
  )?.currency;
  const types = data.inventoryTypes.filter(
    (type) => type.propertyId === data.currentPropertyId,
  );
  const valid = departure > arrival;
  const excludeId = reservation?.id;
  const held = reservation && consuming(reservation) ? reservation : undefined;
  const missing = (id: string | null) =>
    addedNights(held, {
      inventoryTypeId:
        data.units.find((u) => u.id === id)?.inventoryTypeId ?? typeId,
      unitId: id,
      arrival,
      departure,
    });
  const free = (id: string) =>
    !valid ||
    missing(id).every((n) =>
      unitAvailable(data, id, n.arrival, n.departure, excludeId),
    );
  let left: number | null = null;
  if (valid && !unitId)
    try {
      for (const n of missing(null))
        left = Math.min(
          left ?? Infinity,
          availability(data, typeId, n.arrival, n.departure, excludeId).available,
        );
    } catch {
      // Inactive type or dates out of range: the server explains it on saving.
    }
  return (
    <>
      <label className="field">
        <span>{t("Habitación o unidad")}</span>
        <select
          value={unitId}
          onChange={(event) => {
            const unit = data.units.find((u) => u.id === event.target.value);
            onChange({
              typeId: unit?.inventoryTypeId ?? typeId,
              unitId: unit?.id ?? "",
            });
          }}
        >
          <option value="">{t("Asignar más tarde")}</option>
          {types.map((type) => {
            const units = data.units.filter(
              (u) => u.inventoryTypeId === type.id && (u.active || u.id === unitId),
            );
            return units.length ? (
              <optgroup key={type.id} label={type.name}>
                {units.map((unit) => {
                  const open = free(unit.id);
                  return (
                    <option
                      key={unit.id}
                      value={unit.id}
                      disabled={!open && unit.id !== unitId}
                    >
                      {unit.name}
                      {open ? "" : ` · ${t("Ocupada")}`}
                    </option>
                  );
                })}
              </optgroup>
            ) : null;
          })}
        </select>
        {unitId && !free(unitId) ? (
          <small role="alert">
            {t("Esta habitación está ocupada o bloqueada en esas fechas.")}
          </small>
        ) : unitId &&
          valid &&
          !unitAvailable(data, unitId, arrival, departure, excludeId) ? (
          <small>
            {t("Otro calendario o bloqueo también marca estas fechas. Puedes guardar los cambios; comprueba que no sea otra reserva.")}
          </small>
        ) : left !== null && left <= 0 ? (
          <small role="alert">
            {t("No quedan habitaciones de este tipo en esas fechas.")}
          </small>
        ) : null}
      </label>
      <label className="field">
        <span>{t("Tipo de alojamiento")}</span>
        <select
          value={typeId}
          onChange={(event) =>
            onChange({ typeId: event.target.value, unitId: "" })
          }
        >
          {types.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name} · {money(type.baseRateMinor, currency)} / {t("noche")}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
