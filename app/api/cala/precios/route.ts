import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { body, failure } from "@/cala/infrastructure/http/server";
import { assertOrigin } from "@/cala/lib/runtime";
import { DomainError, invariant } from "@/cala/domain/shared/errors";
import { requireCalaAccess, assertWritable } from "@/lib/cala/access";
import { limits, throttle } from "@/lib/cala/throttle";
export const dynamic = "force-dynamic";

/**
 * CALA Intelligence (Pro): the limits of each room type and applying the
 * prices the hotel chose. The suggestions themselves are computed in the
 * browser; pms_pricing runs with the member's own session, so Postgres checks
 * the role, the workspace and each night's version.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = z.string().regex(UUID);

const REFUSALS: Record<string, [number, string]> = {
  SUBSCRIPTION_INACTIVE: [402, "Tu espacio está en modo solo lectura porque la suscripción no está activa."],
  FORBIDDEN: [403, "Tu rol no puede cambiar precios."],
  VERSION_CONFLICT: [409, "Alguien cambió estos precios mientras tanto. Revisa las sugerencias de nuevo."],
  NOT_FOUND: [404, "Ya no existe. Recarga la página."],
  VALIDATION: [400, "Revisa los datos: alguno no es válido."],
  COMMAND_TOO_LARGE: [400, "Son demasiadas noches a la vez. Aplica menos."],
};

async function pricing(client: SupabaseClient, command: Record<string, unknown>) {
  const { data, error } = await client.rpc("pms_pricing", { command });
  if (error) {
    const known = REFUSALS[error.message];
    if (known) throw new DomainError(error.message, known[1], known[0]);
    if (error.code === "42501") throw new DomainError("FORBIDDEN", REFUSALS.FORBIDDEN[1], 403);
    console.error("[CALA pricing]", error.code, error.message.slice(0, 80));
    throw new DomainError("PRICING_UNAVAILABLE", "No pudimos guardar. Inténtalo de nuevo.", 503);
  }
  return data as Record<string, unknown>;
}

export async function GET(request: Request) {
  try {
    const propertyId = new URL(request.url).searchParams.get("propertyId") ?? "";
    invariant(UUID.test(propertyId), "VALIDATION", "Solicitud inválida.", 400);
    const { client, organizationId } = await requireCalaAccess();
    const view = await pricing(client as unknown as SupabaseClient, { type: "read", organizationId, propertyId });
    return NextResponse.json(view, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return failure(error);
  }
}

const money = z.number().int().min(100).max(100_000_000_000);
const input = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rules.save"),
    propertyId: id,
    inventoryTypeId: id,
    floorMinor: money.nullable(),
    ceilingMinor: money.nullable(),
    maxStepBps: z.number().int().min(300).max(5000),
    roundingMinor: z.union([z.literal(1), z.literal(100), z.literal(500), z.literal(1000), z.literal(5000), z.literal(10000)]),
    style: z.enum(["conservative", "balanced", "dynamic"]),
    version: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("apply"),
    propertyId: id,
    ratePlanId: id,
    nights: z
      .array(z.object({ inventoryTypeId: id, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amountMinor: money, version: z.number().int().min(0) }))
      .min(1)
      .max(400),
  }),
]);

export async function POST(request: Request) {
  try {
    assertOrigin(request);
    const asked = input.parse(await body(request));
    const access = await requireCalaAccess();
    assertWritable(access);
    const { organizationId } = access;
    const client = access.client as unknown as SupabaseClient;
    await throttle(limits.outside("pricing", organizationId, 120));
    const { action, propertyId, ...value } = asked;
    if (asked.action === "rules.save")
      invariant(asked.floorMinor === null || asked.ceilingMinor === null || asked.ceilingMinor >= asked.floorMinor, "VALIDATION", "El máximo no puede ser menor que el mínimo.", 400);
    const result = await pricing(client, { type: action, organizationId, propertyId, value });
    if (action === "apply") return NextResponse.json(result);
    return NextResponse.json(await pricing(client, { type: "read", organizationId, propertyId }));
  } catch (error) {
    return failure(error);
  }
}
