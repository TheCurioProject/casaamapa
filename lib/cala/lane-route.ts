import { after } from "next/server";
import { supabaseServerClient } from "@/cala/infrastructure/supabase/server";
import { fastLane, RENEW_BEFORE } from "./fast-lane";
import { sessionToken } from "./session-cookie";

/**
 * The fast lane as a Next route: everywhere but Cloudflare, and on Cloudflare
 * when the session is about to expire. Route handlers may write cookies, so the
 * Supabase client renews the session here.
 */
export async function laneRoute(request: Request) {
  const session = sessionToken(request.headers.get("cookie"), process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  let renewed: { token: string } | null | undefined;
  if (session && session.expiresAt < Date.now() / 1000 + RENEW_BEFORE) {
    const { data } = await (await supabaseServerClient()).auth.getSession();
    renewed = data.session ? { token: data.session.access_token } : null;
  }
  return fastLane(request, process.env, (work) => after(() => work), renewed);
}
