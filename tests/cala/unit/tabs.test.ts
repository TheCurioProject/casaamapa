import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fastLane } from "@/lib/cala/fast-lane";
import { WorkspaceStore, covers, type SyncResponse } from "@/cala/infrastructure/workspace/store";
import { parseMark } from "@/cala/lib/session-mark";
import { paceDelay } from "@/cala/lib/polling";

// Several CALA tabs on one device: nothing is done with another tab's account
// or workspace, and N tabs cost what one does.

const url = "https://abcdefgh.supabase.co";
const env = { DATA_BACKEND: "supabase", NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "pk" };
const orgA = "31000000-0000-4000-8000-00000000000a";
const orgB = "31000000-0000-4000-8000-00000000000b";
const ana = "41000000-0000-4000-8000-00000000000a";
const beto = "41000000-0000-4000-8000-00000000000b";
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const cookieOf = (sub: string, seconds = 3600) =>
  `sb-abcdefgh-auth-token=base64-${b64({ access_token: `${b64({ alg: "HS256" })}.${b64({ sub, exp: Math.floor(Date.now() / 1000) + seconds })}.x` })}; cala-org=${orgB}`;
const calls: { name: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    calls.push({ name: String(input).split("/").pop()!, body: JSON.parse(String(init.body)) });
    return Response.json({ items: [] });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
const ask = (path: string, method: string, headers: Record<string, string>, body?: unknown) =>
  fastLane(
    new Request("https://cala.mx" + path, {
      method,
      headers: { host: "cala.mx", origin: "https://cala.mx", ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  );

test("a tab that still shows Ana does nothing with Beto's session", async () => {
  const headers = { cookie: cookieOf(beto), "X-Cala-User": ana, "Idempotency-Key": "clave-123456" };
  const command = { type: "unit.clean", organizationId: orgA, propertyId: orgA, id: orgA, status: "clean", version: 1 };
  for (const answer of [
    await ask("/api/cala/sync/", "POST", headers, { organizationId: orgA }),
    await ask("/api/cala/commands/", "POST", headers, command),
    await ask("/api/cala/notifications/", "GET", headers),
  ]) {
    expect(answer!.status).toBe(409);
    expect((await answer!.json()).code).toBe("SESSION_CHANGED");
  }
  expect(calls).toEqual([]);
  const own = await ask("/api/cala/sync/", "POST", { ...headers, "X-Cala-User": beto }, { organizationId: orgA });
  expect(own!.status).toBe(200);
  // How long is left of the session: the tabs agree on who renews it.
  expect(Number(own!.headers.get("X-Cala-Session"))).toBeGreaterThan(3500);
});

test("the bell is the one of the tab's workspace, not of the last one opened in the browser", async () => {
  await ask("/api/cala/notifications/", "GET", { cookie: cookieOf(ana), "X-Cala-User": ana, "X-Cala-Org": orgA });
  await ask("/api/cala/notifications/", "GET", { cookie: cookieOf(ana) });
  expect(calls.map((c) => (c.body.command as { organizationId: string }).organizationId)).toEqual([orgA, orgB]);
});

test("the rest of the API acts for the tab's workspace and person", async () => {
  const asked: unknown[] = [];
  const answer = { current: { data: {}, error: null } as { data: unknown; error: unknown } };
  let sent: Record<string, string> = {};
  vi.doMock("next/headers", () => ({
    cookies: async () => ({ get: (name: string) => (name === "cala-org" ? { value: orgB } : undefined) }),
    headers: async () => new Headers(sent),
  }));
  vi.doMock("@/lib/cala/config", () => ({ calaConfiguration: () => ({ ready: true }) }));
  vi.doMock("@/cala/infrastructure/supabase/server", () => ({
    supabaseServerClient: async () => ({
      rpc: async (_: string, args: { org: string }) => {
        asked.push(args.org);
        return answer.current;
      },
    }),
  }));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
  const { requireCalaAccess } = await import("@/lib/cala/access");
  answer.current = { data: { userId: ana, organizationId: orgA }, error: null };
  sent = { cookie: cookieOf(ana), "X-Cala-User": ana, "X-Cala-Org": orgA };
  expect((await requireCalaAccess()).organizationId).toBe(orgA);
  sent = { cookie: cookieOf(ana) };
  await requireCalaAccess();
  expect(asked).toEqual([orgA, orgB]);
  // Another person signed in: refused before asking anything.
  sent = { cookie: cookieOf(beto), "X-Cala-User": ana, "X-Cala-Org": orgA };
  await expect(requireCalaAccess()).rejects.toMatchObject({ code: "SESSION_CHANGED", status: 409 });
  expect(asked).toHaveLength(2);
  // A workspace the tab names and the person lost is never swapped for another.
  answer.current = { data: null, error: { code: "42501", message: "FORBIDDEN" } };
  sent = { cookie: cookieOf(ana), "X-Cala-User": ana, "X-Cala-Org": orgA };
  await expect(requireCalaAccess()).rejects.toMatchObject({ status: 403 });
  sent = { cookie: cookieOf(ana), "X-Cala-Org": "x' or 1=1" };
  await expect(requireCalaAccess()).rejects.toMatchObject({ status: 403 });
  expect(asked).toEqual([orgA, orgB, orgA]);
  vi.unstubAllEnvs();
  vi.doUnmock("next/headers");
  vi.doUnmock("@/lib/cala/config");
  vi.doUnmock("@/cala/infrastructure/supabase/server");
});

const answer = (cursor: string, over: Partial<SyncResponse> = {}) =>
  ({ organizationId: orgA, full: false, fingerprint: "f", cursor, writable: true, bell: "0:0", role: "owner", user: { id: ana, email: "a@b.mx", metadata: {} }, tables: {}, ...over }) as unknown as SyncResponse;
const task = (id: string, title: string) => ({ id, property_id: "p", unit_id: null, kind: "housekeeping", title, status: "pending", priority: "normal", assignee_id: null, version: 1 });

test("cursors say which answer is newer", () => {
  expect(covers("10:12:@2", "10:11:@1")).toBe(true);
  expect(covers("10:11:@1", "10:12:@2")).toBe(false);
  // 10 was still running for the second: it has not seen it.
  expect(covers("10:12:10@2", "11:12:@1")).toBe(false);
  expect(covers("11:12:@2", "10:12:10@1")).toBe(true);
  expect(covers("10:12:10@2", "10:11:10@1")).toBe(true);
  for (const bad of [null, "", "1", "x:y:@1"]) expect(covers(bad, "10:11:@1")).toBeNull();
});

test("what another tab received is used only when nothing is missing in between", () => {
  const store = new WorkspaceStore();
  store.apply(answer("10:10:@100", { full: true, tables: { tasks: { rows: [task("a", "uno")] } } }));
  // Continues exactly, or from something this tab already had.
  expect(store.follows("10:10:@100", answer("12:12:@120"))).toBe(true);
  expect(store.follows("9:9:@90", answer("12:12:@120"))).toBe(true);
  // Continues from something this tab never received.
  expect(store.follows("11:11:@110", answer("12:12:@120"))).toBe(false);
  // Older than what is here.
  expect(store.follows("8:8:@80", answer("9:9:@90"))).toBe(false);
  expect(store.knows(answer("9:9:@90"))).toBe(true);
  expect(store.knows(answer("12:12:@120"))).toBe(false);
  // Nothing written since, but the plan or the notices may have changed with time.
  expect(store.knows(answer("10:10:@130"))).toBe(false);
  expect(store.knows(answer("10:10:@90"))).toBe(true);
  // Other permissions, person or workspace.
  expect(store.follows("10:10:@100", answer("12:12:@120", { fingerprint: "otro" }))).toBe(false);
  expect(store.follows("10:10:@100", answer("12:12:@120", { user: { id: beto, email: null, metadata: {} } as never }))).toBe(false);
  expect(store.follows("10:10:@100", answer("12:12:@120", { organizationId: orgB }))).toBe(false);
  // Everything again, newer: always good.
  expect(store.follows(null, answer("12:12:@120", { full: true, fingerprint: "otro" }))).toBe(true);
});

test("a tab that opens continues from another's workspace, and drops it when the server sends everything", () => {
  const now = Math.floor(Date.now() / 1000);
  const first = new WorkspaceStore();
  first.apply(answer(`10:10:@${now}`, { full: true, tables: { tasks: { rows: [task("a", "uno"), task("b", "dos")] } } }));
  const state = structuredClone(first.share()!);
  const second = new WorkspaceStore();
  expect(second.adopt(state)).toBe(true);
  expect([second.cursor, second.fingerprint, second.userId, second.organizationId]).toEqual([`10:10:@${now}`, "f", ana, orgA]);
  second.apply(answer(`12:12:@${now + 5}`, { tables: { tasks: { ids: ["b"], rows: [task("b", "cambió")] } } }));
  const titles = (s: WorkspaceStore) => [...(s.share()!.tables.get("tasks") as Map<string, { title: string }>).values()].map((t) => t.title);
  expect(titles(second)).toEqual(["uno", "cambió"]);
  expect(titles(first)).toEqual(["uno", "dos"]);
  // Another person: the server answers with theirs and nothing of the first stays.
  second.apply(answer(`13:13:@${now + 6}`, { full: true, fingerprint: "b", tables: { tasks: { rows: [task("z", "de Beto")] } } }));
  expect(titles(second)).toEqual(["de Beto"]);
  for (const bad of [null, {}, { last: {}, tables: new Map() }, { last: state.last, tables: [] }, { last: state.last, tables: new Map([["x", "y"]]) }])
    expect(new WorkspaceStore().adopt(bad as never)).toBe(false);
  // Too old for the server's log: not handed.
  const old = new WorkspaceStore();
  old.apply(answer(`10:10:@${now - 16 * 3600}`, { full: true }));
  expect(old.share()).toBeNull();
});

/** Two tabs: two copies of the module with one shared browser (locks, storage, channel). */
async function browser() {
  const queue = new Map<string, Promise<unknown>>();
  vi.stubGlobal("navigator", {
    onLine: true,
    locks: {
      request: (name: string, _: unknown, work: () => Promise<unknown>) => {
        const mine = (queue.get(name) ?? Promise.resolve()).then(work, work);
        queue.set(name, mine.catch(() => {}));
        return mine;
      },
    },
  });
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: vi.fn(),
  });
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener() {}, removeEventListener() {} });
  const tab = async () => {
    vi.resetModules();
    return import("@/cala/lib/tabs");
  };
  return { storage, a: await tab(), b: await tab() };
}

test("two tabs that read the same at once make one request", async () => {
  const { a, b } = await browser();
  for (const t of [a, b]) t.identify({ userId: ana, organizationId: orgA });
  const shown: unknown[] = [];
  const stops = [a.onShared("bell", () => {}), b.onShared("bell", (v) => shown.push(v))];
  let requests = 0;
  const read = async () => {
    requests++;
    await new Promise((r) => setTimeout(r, 60));
    return { unread: requests };
  };
  const since = Date.now() - 100;
  const [one, two] = await Promise.all([a.shareRead("bell", since, read), b.shareRead("bell", since, read)]);
  expect(requests).toBe(1);
  expect([one.own, two.own]).toEqual([true, false]);
  expect(two.value).toEqual({ unread: 1 });
  expect(shown).toEqual([{ unread: 1 }]);
  // After a change of one's own, it is read again.
  await b.shareRead("bell", Date.now() + 1, read);
  expect(requests).toBe(2);
  // Another workspace never receives it.
  b.identify({ userId: ana, organizationId: orgB });
  await a.shareRead("bell", Date.now() + 1000, read);
  await b.shareRead("bell", 0, read);
  expect(requests).toBe(4);
  stops.forEach((stop) => stop());
});

test("a tab that opens takes the workspace of one already open; alone, it does not wait", async () => {
  const { a, b } = await browser();
  const started = Date.now();
  expect(await b.askForState(null)).toBeNull();
  expect(Date.now() - started).toBeLessThan(400);
  a.identify({ userId: ana, organizationId: orgA });
  const link = a.openTabLink({ receive: () => {}, give: () => ({ tables: new Map([["x", []]]) }) });
  expect(await b.askForState(null)).toEqual({ tables: new Map([["x", []]]) });
  expect(await b.askForState(orgA)).not.toBeNull();
  expect(await b.askForState(orgB)).toBeNull();
  link.close();
  expect(await b.askForState(null)).toBeNull();
});

test("while the session is about to end the requests go one by one; signing out too", async () => {
  const { a, b, storage } = await browser();
  let open = 0, most = 0;
  const server = async () => {
    most = Math.max(most, ++open);
    await new Promise((r) => setTimeout(r, 30));
    open--;
    return new Response("{}", { headers: { "X-Cala-Session": "3600" } });
  };
  vi.stubGlobal("fetch", server);
  await Promise.all([a.calaFetch("/x", () => ({})), b.calaFetch("/x", () => ({}))]);
  expect(most).toBe(2);
  storage.set("cala-renew", String(Date.now() + 20_000));
  most = 0;
  await Promise.all([a.calaFetch("/x", () => ({})), b.calaFetch("/x", () => ({}), true)]);
  expect(most).toBe(1);
  // Renewed: nobody waits any more.
  expect(Number(storage.get("cala-renew"))).toBeGreaterThan(Date.now() + 3_000_000);
});

test("each request names the tab's person and workspace, and a refusal for another session is announced", async () => {
  const { a } = await browser();
  const sent: Headers[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    sent.push(new Headers(init.headers));
    return Response.json({ code: "SESSION_CHANGED" }, { status: 409 });
  });
  await a.calaFetch("/x", () => ({}));
  expect(sent[0].has("X-Cala-User")).toBe(false);
  a.identify({ userId: ana, organizationId: orgA });
  const response = await a.calaFetch("/x", () => ({ headers: { "Content-Type": "application/json" } }));
  expect([sent[1].get("X-Cala-User"), sent[1].get("X-Cala-Org"), sent[1].get("content-type")]).toEqual([ana, orgA, "application/json"]);
  expect(window.dispatchEvent).toHaveBeenCalledTimes(1);
  expect((await response.json()).code).toBe("SESSION_CHANGED");
});

test("marks of the session and the pace of a forgotten screen", () => {
  expect(parseMark("in:5")).toEqual({ state: "in", person: "", time: "5" });
  expect(parseMark(`as:${ana}:5`)).toEqual({ state: "as", person: ana, time: "5" });
  expect(parseMark("out:5")?.state).toBe("out");
  for (const bad of [null, "", "as:5", "in:", "x:5"]) expect(parseMark(bad)).toBeNull();
  // Waiting for proof every 4 seconds, but not all night.
  expect([0, 4 * 60_000, 60 * 60_000].map((idle) => paceDelay(4000, idle))).toEqual([4000, 30_000, 120_000]);
});

test("signing out turns this device's alerts off, and so does another person opening their panel", async () => {
  const { storage } = await browser();
  vi.stubGlobal("localStorage", { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  let on = true;
  const sub = { unsubscribe: async () => ((on = false), true) };
  const worker = { getRegistration: async () => ({ pushManager: { getSubscription: async () => (on ? sub : null) } }) };
  vi.stubGlobal("navigator", { onLine: true, serviceWorker: worker });
  vi.resetModules();
  const tabs = await import("@/cala/lib/tabs");
  const push = await import("@/cala/lib/push-device");
  tabs.identify({ userId: ana, organizationId: orgA });
  push.ownAlerts();
  // The same person, in another workspace too: they stay.
  tabs.identify({ userId: ana, organizationId: orgB });
  expect(await push.dropOthersAlerts()).toBe(false);
  expect(on).toBe(true);
  tabs.identify({ userId: beto, organizationId: orgB });
  expect(await push.dropOthersAlerts()).toBe(true);
  expect(on).toBe(false);
  on = true;
  push.ownAlerts();
  await push.dropAlerts();
  expect([on, storage.has("cala-push")]).toEqual([false, false]);
  // A browser without alerts, or whose push service fails, never stops the exit.
  vi.stubGlobal("navigator", {});
  await push.dropAlerts();
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => Promise.reject(new Error("x")) } });
  await push.dropAlerts();
});
