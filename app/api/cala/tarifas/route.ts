import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { BULK_MAX_NIGHTS, PRICE_MAX, PRICE_MIN } from "@/cala/domain/inventory/bulk-price";
import { requireCalaAccess, assertWritable } from "@/lib/cala/access";
import { limits, throttle } from "@/lib/cala/throttle";
export const dynamic = "force-dynamic";

/**
 * Precio por lote (Tarifas y restricciones): many nights in one request, all
 * or nothing. pms_rates_batch runs with the member's own session, so Postgres
 * checks the role, the workspace and each night's version.
 */
const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const night = z.tuple([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.number().int().min(PRICE_MIN).max(PRICE_MAX), z.number().int().min(0)]);
const input = z.object({
  propertyId: id,
  ratePlanId: id,
  types: z.array(z.object({ id, nights: z.array(night).min(1).max(731) })).min(1).max(500),
});

const REFUSALS: Record<string, [number, string]> = {
  SUBSCRIPTION_INACTIVE: [402, "Tu espacio está en modo solo lectura porque la suscripción no está activa."],
  FORBIDDEN: [403, "Tu rol no puede cambiar precios."],
  VERSION_CONFLICT: [409, "Alguien cambió estos precios mientras tanto. Revísalos y aplica de nuevo."],
  NOT_FOUND: [404, "Ya no existe. Recarga la página."],
  VALIDATION: [400, "Revisa los datos: alguno no es válido."],
  COMMAND_TOO_LARGE: [400, "Son demasiadas noches a la vez. Elige menos fechas o alojamientos."],
};

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const { propertyId, ...value } = input.parse(await body(request));
    invariant(value.types.reduce((n, x) => n + x.nights.length, 0) <= BULK_MAX_NIGHTS, "COMMAND_TOO_LARGE", REFUSALS.COMMAND_TOO_LARGE[1], 400);
    const access = await requireCalaAccess();
    assertWritable(access);
    await throttle(limits.outside("pricing", access.organizationId, 120));
    const { data, error } = await (access.client as unknown as SupabaseClient).rpc("pms_rates_batch", {
      command: { organizationId: access.organizationId, propertyId, value },
    });
    if (error) {
      const known = REFUSALS[error.message] ?? (error.code === "42501" ? REFUSALS.FORBIDDEN : null);
      if (known) throw new DomainError(REFUSALS[error.message] ? error.message : "FORBIDDEN", known[1], known[0]);
      console.error("[CALA rates]", error.code, error.message.slice(0, 80));
      throw new DomainError("RATES_UNAVAILABLE", "No pudimos guardar. Inténtalo de nuevo.", 503);
    }
    return NextResponse.json(data);
  } catch (error) {
    return failure(error);
  }
}
