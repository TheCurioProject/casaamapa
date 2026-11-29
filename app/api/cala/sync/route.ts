import { laneRoute } from "@/lib/cala/lane-route";
export const dynamic = "force-dynamic";
// Same code Cloudflare runs before Next (see src/lib/cala/fast-lane.ts).
const run = async (request: Request) =>
  (await laneRoute(request)) ?? Response.json({ code: "NOT_FOUND", message: "No disponible." }, { status: 404 });
export const GET = run;
export const POST = run;
