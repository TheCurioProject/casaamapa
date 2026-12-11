import type { InventoryBlock } from "../model";

export type BlockSourceKey =
  | "airbnb"
  | "booking"
  | "expedia"
  | "vrbo"
  | "ical"
  | "retreat"
  | "manual";

export interface BlockSource {
  key: BlockSourceKey;
  /** "Airbnb", "Booking.com", "Retiro", "Bloqueo"… */
  name: string;
  /** What else the reason says ("reserva externa", the retreat's title, the host's note). */
  detail: string;
  /** Comes from an OTA calendar: it goes away when the OTA frees the dates. */
  external: boolean;
}

const OTAS: [BlockSourceKey, RegExp, string][] = [
  ["airbnb", /airbnb/i, "Airbnb"],
  ["booking", /booking/i, "Booking.com"],
  ["expedia", /expedia/i, "Expedia"],
  ["vrbo", /vrbo|homeaway/i, "Vrbo"],
];

/**
 * Who closed the dates, read from the block's reason. The database writes
 * "Airbnb · reserva externa", "Booking.com · reserva externa",
 * "Calendario externo · reserva externa" for OTA calendars, "Retiro · <title>"
 * for retreats; anything else is the host's own block.
 */
export function blockSource(block: Pick<InventoryBlock, "reason">): BlockSource {
  const reason = (block.reason ?? "").trim();
  const [head, ...rest] = reason.split(" · ");
  const tail = rest.join(" · ");
  for (const [key, pattern, name] of OTAS)
    if (pattern.test(reason))
      return { key, name, detail: pattern.test(head) ? tail : reason, external: true };
  if (/^calendario externo\b/i.test(head) || /importado desde ical/i.test(reason))
    return { key: "ical", name: "Calendario externo", detail: tail, external: true };
  if (/^retiro$/i.test(head))
    return { key: "retreat", name: "Retiro", detail: tail, external: false };
  return { key: "manual", name: "Bloqueo", detail: reason, external: false };
}

/** Sources in the order the calendar legend lists them. */
export const BLOCK_SOURCES: { key: BlockSourceKey; name: string }[] = [
  { key: "airbnb", name: "Airbnb" },
  { key: "booking", name: "Booking.com" },
  { key: "expedia", name: "Expedia" },
  { key: "vrbo", name: "Vrbo" },
  { key: "ical", name: "Otro calendario" },
  { key: "retreat", name: "Retiro" },
  { key: "manual", name: "Bloqueo manual" },
];
