import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createServerClient } from "@supabase/ssr";
import { fastLane } from "@/lib/cala/fast-lane";
import { sessionToken } from "@/lib/cala/session-cookie";
import { apiPath } from "@/cala/features/workspace/context";
import { pollDelay } from "@/cala/lib/polling";
import { WorkspaceStore, type SyncResponse } from "@/cala/infrastructure/workspace/store";

const url = "https://abcdefgh.supabase.co";
const env = { DATA_BACKEND: "supabase", NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "pk" };
const org = "31000000-0000-4000-8000-00000000000a";
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const jwt = (seconds = 3600, pad = 0) => `${b64({ alg: "HS256" })}.${b64({ exp: Math.floor(Date.now() / 1000) + seconds, name: "José 🌊", pad: "x".repeat(pad) })}.c2lnbmF0dXJl`;

/** Cookies exactly as @supabase/ssr writes them (chunked when long). */
async function cookiesFor(token: string) {
  const jar = new Map<string, string>();
  const client = createServerClient(url, "pk", {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (all) => all.forEach((c) => jar.set(c.name, c.value)) },
  });
  vi.stubGlobal("fetch", async () => Response.json({ id: "u", aud: "authenticated", email: "a@b.mx", user_metadata: {}, app_metadata: {}, created_at: "2026-01-01" }));
  await client.auth.setSession({ access_token: token, refresh_token: "r" });
  return [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");
}
const calls: { name: string; auth: string | null; body: Record<string, unknown> }[] = [];
let answer: (name: string) => Response;
beforeEach(() => {
  calls.length = 0;
  answer = (name) => (name === "pms_command" ? Response.json({ id: "x", message: "Cambios guardados" }) : Response.json({ full: true }));
});
afterEach(() => vi.unstubAllGlobals());
function database() {
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const name = String(input).split("/").pop()!;
    calls.push({ name, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    return answer(name);
  });
}
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://cala.mx" + path, { method: "POST", body: JSON.stringify(body), headers: { host: "cala.mx", origin: "https://cala.mx", ...headers } });
const command = { type: "unit.clean", organizationId: org, propertyId: org, id: org, status: "clean", version: 1 };

test("reads the session cookies Supabase writes, short or split in chunks", async () => {
  for (const pad of [0, 6000]) {
    const token = jwt(3600, pad);
    const cookie = await cookiesFor(token);
    expect(cookie.includes(".1=")).toBe(pad > 0);
    expect(sessionToken(cookie, url)?.token).toBe(token);
  }
  for (const bad of [null, "", "sb-abcdefgh-auth-token=base64-%%%", "sb-otro-auth-token=x"]) expect(sessionToken(bad, url)).toBeNull();
});

test("opening or refreshing the panel costs ONE request to the database, with the person's own token", async () => {
  const token = jwt();
  const cookie = await cookiesFor(token);
  database();
  const response = await fastLane(post("/api/cala/sync/", { organizationId: org, cursor: "1:1:@1", fingerprint: "f" }, { cookie }), env);
  expect(response!.status).toBe(200);
  expect(response!.headers.get("cache-control")).toContain("no-store");
  expect(calls).toEqual([{ name: "pms_sync", auth: `Bearer ${token}`, body: { org, cursor: "1:1:@1", fingerprint: "f" } }]);
});

test("saving costs two and brings the changes back; a failed read never hides a saved change", async () => {
  const cookie = await cookiesFor(jwt());
  database();
  const headers = { cookie, "Idempotency-Key": "clave-123456", "X-Cala-Cursor": "1:1:@1", "X-Cala-Fingerprint": "f" };
  const background: Promise<unknown>[] = [];
  const ok = await fastLane(post("/api/cala/commands/", command, headers), env, (w) => background.push(w));
  expect(await ok!.json()).toEqual({ id: "x", message: "Cambios guardados", sync: { full: true } });
  expect(calls.map((c) => c.name)).toEqual(["pms_command", "pms_sync"]);
  expect(calls[0].body.idempotency_key).toBe("clave-123456");
  answer = (name) => (name === "pms_command" ? Response.json({ id: "x", message: "ok" }) : new Response("", { status: 500 }));
  expect(await (await fastLane(post("/api/cala/commands/", command, headers), env))!.json()).toEqual({ id: "x", message: "ok" });
});

test("refuses foreign origins, missing sessions and lapsed plans with clear answers", async () => {
  const cookie = await cookiesFor(jwt());
  database();
  const foreign = await fastLane(post("/api/cala/commands/", command, { cookie, origin: "https://malo.mx" }), env);
  expect(foreign!.status).toBe(403);
  expect((await fastLane(post("/api/cala/sync/", {}), env))!.status).toBe(401);
  expect(calls).toEqual([]);
  const refuse = (status: number, code: string, message: string) => (answer = () => Response.json({ code, message }, { status }));
  refuse(400, "P0001", "SUBSCRIPTION_INACTIVE");
  const lapsed = await fastLane(post("/api/cala/commands/", command, { cookie }), env);
  expect(lapsed!.status).toBe(402);
  expect((await lapsed!.json()).message).toMatch(/solo lectura/);
  refuse(403, "42501", "FORBIDDEN");
  expect((await fastLane(post("/api/cala/sync/", { organizationId: org }, { cookie }), env))!.status).toBe(403);
  refuse(401, "PGRST301", "JWT expired");
  expect((await fastLane(post("/api/cala/sync/", {}, { cookie }), env))!.status).toBe(401);
  refuse(500, "XX000", "detalle interno de la base");
  expect(JSON.stringify(await (await fastLane(post("/api/cala/sync/", {}, { cookie }), env))!.json())).not.toContain("interno");
});

test("a session about to expire goes to Next, which renews it; other addresses too", async () => {
  const cookie = await cookiesFor(jwt(5));
  database();
  expect(await fastLane(post("/api/cala/sync/", {}, { cookie }), env)).toBeNull();
  const renewed = jwt();
  expect((await fastLane(post("/api/cala/sync/", {}, { cookie }), env, undefined, { token: renewed }))!.status).toBe(200);
  expect(calls[0].auth).toBe(`Bearer ${renewed}`);
  // The renewal failed (signed out elsewhere): back to the sign-in screen.
  expect((await fastLane(post("/api/cala/sync/", {}, { cookie }), env, undefined, null))!.status).toBe(401);
  for (const path of ["/", "/api/cala/session/", "/api/cala/team/", "/admin/inicio/", "/api/cala/sync/x/"])
    expect(await fastLane(new Request("https://cala.mx" + path), env)).toBeNull();
});

test("the panel slows down when nobody touches it and never pays a redirect", () => {
  expect([0, 59_000, 61_000, 301_000, 31 * 60_000, 3 * 3600_000].map(pollDelay)).toEqual([15_000, 15_000, 30_000, 60_000, 120_000, 300_000]);
  expect(apiPath("/api/sync")).toBe("/api/cala/sync/");
  expect(apiPath("/api/sync?a=1&b=/x")).toBe("/api/cala/sync/?a=1&b=/x");
  expect(apiPath("/api/team/")).toBe("/api/cala/team/");
});

test("the store applies changes, keeps what did not change and starts over on a full read", () => {
  const store = new WorkspaceStore();
  const base = { organizationId: org, fingerprint: "f", writable: true, bell: "0:0", role: "owner", user: { id: "u", email: "a@b.mx", metadata: {} } };
  const task = (id: string, title: string) => ({ id, property_id: "p", unit_id: null, kind: "housekeeping", title, status: "pending", priority: "normal", assignee_id: null, version: 1 });
  const property = { id: "p", organization_id: org, name: "Casa", concept: "hotel", timezone: "America/Mexico_City", currency: "MXN", country_code: "MX", city: "", address: "", onboarding_state: { complete: true }, version: 1 };
  store.apply({ ...base, full: true, cursor: "1", tables: { properties: { rows: [property] }, tasks: { rows: [task("a", "uno"), task("b", "dos")] }, rate_day: { rows: [{ property_id: "p", inventory_type_id: "t", rate_plan_id: "r", days: [["2030-01-01", 5000, 2, 30, 5, 3]] }] } } } as unknown as SyncResponse);
  const first = store.snapshot();
  expect(first.tasks.map((t) => t.title)).toEqual(["uno", "dos"]);
  expect(first.rateDays[0]).toMatchObject({ date: "2030-01-01", amountMinor: 5000, minStay: 2, closed: true, cta: false, ctd: true, version: 3 });
  expect(store.apply({ ...base, full: false, cursor: "2", tables: { tasks: { ids: ["a", "b", "c"], rows: [task("a", "uno!"), task("c", "tres")] } } } as unknown as SyncResponse)).toBe(true);
  const second = store.snapshot();
  expect(second.tasks.map((t) => t.title)).toEqual(["uno!", "tres"]);
  expect(second.properties).toBe(first.properties);
  expect(second.rateDays).toBe(first.rateDays);
  expect(store.apply({ ...base, full: false, cursor: "3", tables: {} })).toBe(false);
  expect(store.apply({ ...base, full: false, cursor: "4", writable: false, tables: {} })).toBe(true);
  store.apply({ ...base, full: true, cursor: "5", tables: { properties: { rows: [property] }, tasks: { rows: [] } } } as unknown as SyncResponse);
  expect(store.snapshot().tasks).toEqual([]);
});
