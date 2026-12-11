import { describe, expect, it } from "vitest";
import { blockSource } from "@/cala/domain/inventory/block-source";

describe("blockSource", () => {
  it("reads the OTA from the reasons the calendar sync writes", () => {
    expect(blockSource({ reason: "Airbnb · reserva externa" })).toMatchObject({
      key: "airbnb",
      name: "Airbnb",
      detail: "reserva externa",
      external: true,
    });
    expect(blockSource({ reason: "Booking.com · reserva externa" }).key).toBe("booking");
    expect(blockSource({ reason: "Vrbo · reserva externa" }).key).toBe("vrbo");
    expect(blockSource({ reason: "Calendario externo · reserva externa" }).key).toBe("ical");
    expect(blockSource({ reason: "Bloqueo importado desde iCal" }).key).toBe("ical");
  });
  it("keeps retreats and the host's own blocks apart", () => {
    expect(blockSource({ reason: "Retiro · Yoga de invierno" })).toMatchObject({
      key: "retreat",
      detail: "Yoga de invierno",
      external: false,
    });
    expect(blockSource({ reason: "Mantenimiento alberca" })).toMatchObject({
      key: "manual",
      detail: "Mantenimiento alberca",
    });
    // Old admin blocks that named the OTA in free text still get its color.
    expect(blockSource({ reason: "Reserva de Airbnb (Not available)" }).key).toBe("airbnb");
  });
});
