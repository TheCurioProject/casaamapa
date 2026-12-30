import { NextResponse } from "next/server";
import { schoolYears } from "@/lib/cala/seasons";
export const dynamic = "force-dynamic";

/** Mexico's official school holidays (public, the same for everyone): what high season is computed with. */
export async function GET() {
  try {
    return NextResponse.json({ years: await schoolYears() }, { headers: { "Cache-Control": "public, max-age=86400" } });
  } catch {
    // The panel keeps its rules and asks again another day.
    return NextResponse.json({ years: null }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
