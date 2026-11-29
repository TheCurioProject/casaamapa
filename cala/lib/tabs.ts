"use client";
/**
 * Several CALA tabs or windows on one device.
 *
 *  - `calaFetch`: every request says which person and workspace THIS tab shows
 *    (cookies are shared by all tabs), so the server refuses to act for another.
 *  - `turn`: one tab at a time (Web Locks). Waking up with ten tabs costs one
 *    request, and only one of them renews the session.
 *  - `shareRead`: what one tab reads, the others use.
 *  - `openTabLink`: the changes one tab receives reach the rest, and a tab that
 *    opens takes the workspace from one already open instead of downloading it.
 *
 * Everything travels inside the browser, between pages of this site, and is
 * never written to disk. Without support for it, each tab works on its own.
 */
type Person = { userId: string; organizationId: string };
let me: Person | null = null;

/** Who this tab shows. null: nobody yet, or nobody any more. */
export function identify(next: Person | null) {
  if (next?.userId !== me?.userId || next?.organizationId !== me?.organizationId) kept.clear();
  me = next;
}
export const identity = () => me;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- one at a time -----------------------------------------------------------

/**
 * One tab at a time. `waited`: another one had the turn just now. A tab that
 * does not give it back (asleep, hung) never blocks the others for long.
 */
export async function turn<T>(name: string, work: (waited: boolean) => Promise<T>, patience = 8000): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks?.request || typeof AbortSignal.timeout !== "function") return work(false);
  let started = false;
  const asked = Date.now();
  try {
    return (await locks.request(name, { signal: AbortSignal.timeout(patience) }, async () => {
      started = true;
      const waited = Date.now() - asked > 15;
      // What the other tab got may still be on its way here.
      if (waited) await pause(40);
      return work(waited);
    })) as T;
  } catch (error) {
    if (started) throw error;
    return work(true);
  }
}

// ---- requests ----------------------------------------------------------------

const RENEW_KEY = "cala-renew";
/** Supabase's client renews from 90 seconds before the end. */
const RENEW_MARGIN = 95_000;
function renewalDue() {
  try {
    const at = Number(window.localStorage.getItem(RENEW_KEY));
    return at > 0 && at - Date.now() < RENEW_MARGIN;
  } catch {
    return false;
  }
}
function noteRenewal(response: Response) {
  const seconds = Number(response.headers.get("X-Cala-Session") ?? NaN);
  if (!Number.isFinite(seconds)) return;
  try {
    // This device's clock may be wrong: the server says how long is left.
    const at = Date.now() + seconds * 1000;
    if (Math.abs(at - Number(window.localStorage.getItem(RENEW_KEY))) > 5000) window.localStorage.setItem(RENEW_KEY, String(at));
  } catch {
    /* without storage every tab renews by itself */
  }
}

/**
 * fetch of CALA's API. While the session is about to be renewed the tabs take
 * turns: the first renews it and the rest use the new one. `exclusive` is for
 * signing out: a renewal in another tab must not bring the session back.
 */
export async function calaFetch(url: string, init: () => RequestInit, exclusive = false): Promise<Response> {
  const send = () => {
    const options = init();
    const headers = new Headers(options.headers);
    if (me) {
      headers.set("X-Cala-User", me.userId);
      headers.set("X-Cala-Org", me.organizationId);
    }
    return fetch(url, { cache: "no-store", ...options, headers });
  };
  const response = exclusive || renewalDue() ? await turn("cala-renew", send) : await send();
  noteRenewal(response);
  if (response.status === 409 && me) {
    const answer = (await response.clone().json().catch(() => null)) as { code?: string } | null;
    if (answer?.code === "SESSION_CHANGED") window.dispatchEvent(new Event("cala-session-changed"));
  }
  return response;
}

// ---- the channel ---------------------------------------------------------------

type Packet = { kind: string } & Record<string, unknown>;
type Handler = (packet: Packet) => void;
const handlers = new Map<string, Set<Handler>>();
let channel: BroadcastChannel | null = null;
let users = 0;
let sleeping: ReturnType<typeof setTimeout> | undefined;
const ALIVE_KEY = "cala-alive";
/** Leaves word that a panel is open here, for the next tab to wait for its answer. */
function stamp(alive = true) {
  try {
    if (!alive) window.localStorage.removeItem(ALIVE_KEY);
    else if (me) window.localStorage.setItem(ALIVE_KEY, String(Date.now()));
  } catch {
    /* without storage the next tab waits the minimum */
  }
}
function someoneAlive() {
  try {
    return Date.now() - Number(window.localStorage.getItem(ALIVE_KEY)) < LISTEN_HIDDEN_MS;
  } catch {
    return false;
  }
}
/** A tab nobody looks at for this long stops listening; it catches up on return. */
const LISTEN_HIDDEN_MS = 5 * 60_000;

function connect() {
  if (channel || users === 0 || typeof BroadcastChannel === "undefined") return;
  channel = new BroadcastChannel("cala-panel");
  channel.onmessage = ({ data }) => {
    if (typeof data?.kind === "string") handlers.get(data.kind)?.forEach((handle) => handle(data as Packet));
  };
}
function disconnect() {
  channel?.close();
  channel = null;
}
function lifecycle() {
  clearTimeout(sleeping);
  stamp();
  if (document.visibilityState === "visible") connect();
  else sleeping = setTimeout(disconnect, LISTEN_HIDDEN_MS);
}
function closing() {
  disconnect();
  stamp(false);
}
function hold() {
  if (typeof window === "undefined") return () => {};
  if (users++ === 0) {
    document.addEventListener("visibilitychange", lifecycle);
    // Asleep or kept by the Back button: messages would only pile up.
    document.addEventListener("freeze", disconnect);
    document.addEventListener("resume", connect);
    window.addEventListener("pagehide", closing);
    window.addEventListener("pageshow", connect);
  }
  connect();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--users > 0) return;
    clearTimeout(sleeping);
    disconnect();
    document.removeEventListener("visibilitychange", lifecycle);
    document.removeEventListener("freeze", disconnect);
    document.removeEventListener("resume", connect);
    window.removeEventListener("pagehide", closing);
    window.removeEventListener("pageshow", connect);
  };
}
function post(packet: Packet) {
  try {
    channel?.postMessage(packet);
  } catch {
    /* something that cannot be copied: the other tabs read it themselves */
  }
}
function listen(kind: string, handle: Handler) {
  const release = hold();
  const set = handlers.get(kind) ?? new Set();
  handlers.set(kind, set.add(handle));
  return () => {
    set.delete(handle);
    release();
  };
}
const mine = (packet: Packet) =>
  Boolean(me && packet.user === me.userId && packet.org === me.organizationId);

// ---- what one tab reads, the others use ----------------------------------------

const kept = new Map<string, { at: number; value: unknown }>();
const readers = new Map<string, Set<(value: unknown) => void>>();
function keep(name: string, at: number, value: unknown) {
  if ((kept.get(name)?.at ?? 0) > at) return false;
  kept.set(name, { at, value });
  return true;
}

/**
 * Reads `name` unless this or another tab already read it after `since`.
 * `own`: this tab made the request.
 */
export async function shareRead<T>(name: string, since: number, read: () => Promise<T>): Promise<{ value: T; own: boolean }> {
  const asked = me;
  const known = () => {
    const last = kept.get(name);
    return asked === me && last && last.at >= since ? { value: last.value as T, own: false } : null;
  };
  if (!asked) return { value: await read(), own: true };
  return (
    known() ??
    turn(`cala-read:${asked.userId}:${asked.organizationId}:${name}`, async () => {
      const last = known();
      if (last) return last;
      const at = Date.now();
      const value = await read();
      if (asked === me) publish(name, value, at);
      return { value, own: true };
    })
  );
}
/** A value the other tabs should show too. */
export function publish(name: string, value: unknown, at = Date.now()) {
  if (!me || !keep(name, at, value)) return;
  post({ kind: "read", user: me.userId, org: me.organizationId, name, at, value });
}
/** Runs when another tab reads `name`. */
export function onShared<T>(name: string, use: (value: T) => void) {
  const set = readers.get(name) ?? new Set();
  readers.set(name, set.add(use as (value: unknown) => void));
  const stop = listen("read", (packet) => receiveRead(packet));
  return () => {
    set.delete(use as (value: unknown) => void);
    stop();
  };
}
function receiveRead(packet: Packet) {
  const { name, at, value } = packet as unknown as { name: string; at: number; value: unknown };
  if (!mine(packet) || typeof name !== "string" || typeof at !== "number") return;
  if (kept.get(name)?.at === at || !keep(name, at, value)) return;
  readers.get(name)?.forEach((use) => use(value));
}

// ---- the workspace -------------------------------------------------------------

/** Changes (and the workspace itself) between the tabs that show the same one. */
export function openTabLink<Response, State>(options: {
  /** Another tab's answer, and the cursor it continued from. */
  receive: (base: string | null, response: Response) => void;
  /** The workspace of this tab, for one that opens. */
  give: () => State | null;
}) {
  const stopSync = listen("sync", (packet) => {
    if (mine(packet)) options.receive(packet.base as string | null, packet.response as Response);
  });
  const stopHello = listen("hello", (packet) => {
    const wanted = packet.org as string | null;
    if (!me || (wanted && wanted !== me.organizationId)) return;
    reply(packet.nonce, { kind: "offer", from: tabId });
  });
  const stopAsk = listen("give", (packet) => {
    if (packet.to !== tabId) return;
    const state = options.give();
    if (state) reply(packet.nonce, { kind: "state", state });
  });
  stamp();
  return {
    send(base: string | null, response: Response) {
      stamp();
      if (me) post({ kind: "sync", user: me.userId, org: me.organizationId, base, response });
    },
    close() {
      stopSync();
      stopHello();
      stopAsk();
    },
  };
}

const tabId = Math.random().toString(36).slice(2);
/** Only the tab that opens listens there: the rest do not copy a workspace. */
const aside = (nonce: unknown) => `cala-tab:${String(nonce)}`;
function reply(nonce: unknown, packet: Packet) {
  if (typeof nonce !== "string" || typeof BroadcastChannel === "undefined") return;
  const line = new BroadcastChannel(aside(nonce));
  try {
    line.postMessage(packet);
  } catch {
    /* it downloads its own */
  }
  // Closing at once may drop what was just sent.
  setTimeout(() => line.close(), 1000);
}

/** Alone, opening must not wait; with another tab, its answer is worth it. */
const ALONE_MS = 60;
const OFFER_MS = 400;
const STATE_MS = 1500;
/**
 * Asks the open tabs for the workspace. Nothing of it may be shown until the
 * server confirms it (same person, same permissions) and adds what changed.
 */
export function askForState<State>(organizationId: string | null): Promise<State | null> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(null);
  const release = hold();
  const nonce = `${tabId}${Math.random().toString(36).slice(2)}`;
  const line = new BroadcastChannel(aside(nonce));
  return new Promise<State | null>((resolve) => {
    // If this page was busy, an answer may be waiting behind the timer.
    let timer = setTimeout(() => (timer = setTimeout(() => end(null), 30)), someoneAlive() ? OFFER_MS : ALONE_MS);
    const end = (state: State | null) => {
      clearTimeout(timer);
      line.close();
      release();
      resolve(state);
    };
    let chosen = false;
    line.onmessage = ({ data }) => {
      if (data?.kind === "offer" && !chosen) {
        chosen = true;
        clearTimeout(timer);
        timer = setTimeout(() => end(null), STATE_MS);
        post({ kind: "give", to: data.from, nonce });
      } else if (data?.kind === "state" && chosen) end(data.state as State);
    };
    post({ kind: "hello", nonce, org: organizationId });
  });
}
