"use client";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import type { Snapshot, CommandResult, Permission } from "@/cala/domain/model";
import { browserPreferences } from "@/cala/lib/browser-preferences";
import { today } from "@/cala/domain/shared/dates";
import { beginActivity, type ActivityKind } from "@/cala/lib/activity";
import {
  WorkspaceStore,
  type StoreState,
  type SyncResponse,
} from "@/cala/infrastructure/workspace/store";
import { calaFetch, identify, openTabLink, turn } from "@/cala/lib/tabs";
import { pollDelay } from "@/cala/lib/polling";
import { recallSchoolYears, refreshSchoolYears } from "@/cala/lib/school-years";
import { dropAlerts } from "@/cala/lib/push-device";
import { announceSignOut } from "@/cala/lib/session-mark";
export type SyncStatus = "synced" | "refreshing" | "offline" | "error";
interface Workspace {
  data: Snapshot;
  refresh: () => Promise<void>;
  command: (input: Record<string, unknown>) => Promise<CommandResult>;
  select: (organizationId: string, propertyId?: string) => Promise<void>;
  notify: (message: string, kind?: "success" | "warning" | "error") => void;
  can: (permission: Permission) => boolean;
  busy: boolean;
  syncStatus: SyncStatus;
  lastRefreshedAt: number;
  syncError: string;
}
export const WorkspaceContext = createContext<Workspace | null>(null);
export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw Error("Workspace context missing");
  return ctx;
}
/** Organization-overview dialogs keep their property's command and date scope. */
export function PropertyWorkspace({
  propertyId,
  children,
}: {
  propertyId: string;
  children: ReactNode;
}) {
  const workspace = useWorkspace();
  const property = workspace.data.properties.find((p) => p.id === propertyId);
  if (!property)
    return (
      <p className="notice error" role="alert">
        Ya no tienes acceso a esta propiedad. Actualiza la vista.
      </p>
    );
  return (
    <WorkspaceContext.Provider
      value={{
        ...workspace,
        data: {
          ...workspace.data,
          currentPropertyId: property.id,
          today: today(property.timezone),
        },
        command: (input) =>
          workspace.command({ ...input, propertyId: property.id }),
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}
/**
 * Calls the CALA API. Writes always register as pending work (loader + busy
 * button); reads only when `activity` is given, so background polling stays
 * silent. Pass `activity: false` to opt a write out.
 */
export async function api<T>(
  url: string,
  options?: RequestInit & { exclusive?: boolean },
  activity?: { kind?: ActivityKind; label?: string } | false,
): Promise<T> {
  const method = (options?.method ?? "GET").toUpperCase();
  const end =
    activity === false || (!activity && method === "GET")
      ? null
      : beginActivity(
          activity?.kind ?? (method === "GET" ? "load" : "save"),
          activity?.label ?? (method === "GET" ? undefined : "Procesando…"),
        );
  try {
    return await request<T>(url, options);
  } finally {
    end?.();
  }
}
/** Trailing slash included: without it every call cost a redirect more. */
export const apiPath = (url: string) =>
  url
    .replace(/^\/api\//, "/api/cala/")
    .replace(/^([^?#]*[^/?#])(?=$|[?#])/, "$1/");
async function request<T>(
  url: string,
  { exclusive, ...options }: RequestInit & { exclusive?: boolean } = {},
): Promise<T> {
  const response = await calaFetch(
    apiPath(url),
    () => ({
      ...options,
      signal:
        options.signal ??
        (typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(25000)
          : undefined),
      headers: { "Content-Type": "application/json", ...options.headers },
    }),
    exclusive,
  );
  const result = await response.json();
  if (!response.ok) {
    const details = result.field_errors
      ?.map(
        (e: { field: string; message: string }) => `${e.field}: ${e.message}`,
      )
      .join(" · ");
    throw Object.assign(
      new Error(
        details || result.message || "No pudimos completar la operación.",
      ),
      { status: response.status, code: result.code },
    );
  }
  return result as T;
}
/** Closes the session here and in every other tab of this browser, and its alerts. */
export async function signOut() {
  await api("/api/session", {
    method: "POST",
    body: JSON.stringify({ action: "logout" }),
    exclusive: true,
  });
  announceSignOut();
  await dropAlerts();
}
/** Panel seen this recently: coming back to the tab needs no request. */
const FRESH_MS = 5000;
type Scope = { organizationId: string; propertyId: string };
/** What the panel needs to stay live: the store and one call to the server. */
export async function syncStore(
  store: WorkspaceStore,
  organizationId: string | null,
  activity: { kind?: ActivityKind; label?: string } | false = false,
) {
  const response = await api<SyncResponse>(
    "/api/sync",
    {
      method: "POST",
      body: JSON.stringify({
        organizationId,
        cursor: store.cursor,
        fingerprint: store.fingerprint,
      }),
    },
    activity,
  );
  // Hint for the rest of the API (team, documents…); membership is rechecked.
  // Requests of this tab name its own workspace: the cookie belongs to them all.
  if (!document.cookie.split("; ").includes(`cala-org=${response.organizationId}`))
    document.cookie = `cala-org=${response.organizationId}; path=/; max-age=31536000; samesite=lax${window.location.protocol === "https:" ? "; secure" : ""}`;
  return response;
}
export function WorkspaceProvider({
  store: initialStore,
  initial,
  children,
  onSessionExpired,
}: {
  store: WorkspaceStore;
  initial: Snapshot;
  children: ReactNode;
  onSessionExpired: () => void;
}) {
  const pending = useRef(new Map<string, string>()),
    operations = useRef(0);
  const store = useRef(initialStore);
  const scope = useRef<Scope>({
    organizationId: initial.currentOrganizationId,
    propertyId: initial.currentPropertyId,
  });
  // Answers can arrive out of order: an older one never replaces a newer one.
  const sequence = useRef(0),
    applied = useRef(0);
  const reading = useRef<Promise<void> | null>(null);
  // When this tab last heard from the server, by itself or through another tab.
  const heard = useRef(0);
  const link = useRef<ReturnType<typeof openTabLink<SyncResponse, StoreState>> | null>(null);
  const [data, setData] = useState(() => {
      recallSchoolYears();
      return initial;
    }),
    [busy, setBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("synced"),
    [syncError, setSyncError] = useState("");
  const [lastRefreshedAt, setLastRefreshedAt] = useState(() => Date.now());
  const [toast, setToast] = useState<{ message: string; kind: string } | null>(
    null,
  );
  const notify = useCallback(
    (message: string, kind = "success") => setToast({ message, kind }),
    [],
  );
  const apply = useCallback((response: SyncResponse, own: boolean) => {
    const bell = store.current.bell;
    const changed = store.current.apply(response);
    if (changed) {
      const next = store.current.snapshot(scope.current.propertyId);
      scope.current = {
        organizationId: next.currentOrganizationId,
        propertyId: next.currentPropertyId,
      };
      setData(next);
    } else
      setData((current) => {
        // Midnight passed with the panel open.
        const property = current.properties.find((p) => p.id === current.currentPropertyId);
        const day = today(property?.timezone);
        return day === current.today ? current : { ...current, today: day };
      });
    setSyncStatus("synced");
    setSyncError("");
    setLastRefreshedAt(Date.now());
    heard.current = Date.now();
    if (bell && bell !== store.current.bell)
      window.dispatchEvent(new CustomEvent("cala-bell", { detail: { own } }));
  }, []);
  /** An answer to this tab; the other tabs get it too. */
  const accept = useCallback(
    (response: SyncResponse, ticket: number, base: string | null) => {
      const late = ticket < applied.current;
      applied.current = Math.max(applied.current, ticket);
      if (store.current.organizationId !== response.organizationId) return;
      link.current?.send(base, response);
      // Something newer is already here (this tab's or another's).
      if (!(store.current.knows(response) ?? late)) return apply(response, true);
      heard.current = Date.now();
      setSyncStatus("synced");
      setSyncError("");
    },
    [apply],
  );
  const read = useCallback(async () => {
    if (!navigator.onLine) {
      setSyncStatus("offline");
      return;
    }
    if (reading.current) return reading.current;
    const ticket = ++sequence.current;
    const base = store.current.cursor;
    const work = (async () => {
      setSyncStatus("refreshing");
      try {
        accept(await syncStore(store.current, scope.current.organizationId), ticket, base);
      } catch (e) {
        if ((e as { status?: number }).status === 401) onSessionExpired();
        else if (ticket >= applied.current) {
          setSyncStatus(navigator.onLine ? "error" : "offline");
          setSyncError(
            "No pudimos actualizar los datos. Comprueba tu conexión y vuelve a intentar.",
          );
          throw e;
        }
      }
    })();
    reading.current = work;
    try {
      await work;
    } finally {
      if (reading.current === work) reading.current = null;
    }
  }, [accept, onSessionExpired]);
  /** After a write: a read that started before it would not include it. */
  const refresh = useCallback(async () => {
    if (reading.current) await reading.current.catch(() => {});
    return read();
  }, [read]);
  // Once the panel is up: the official school holidays, once a week.
  useEffect(() => {
    const timer = setTimeout(
      () => void refreshSchoolYears().then((changed) => changed && setData((current) => ({ ...current }))),
      3000,
    );
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!toast || toast.kind === "error") return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let touched = Date.now();
    let alive = true;
    let asked = 0,
      failures = 0;
    if (!heard.current) heard.current = Date.now();
    const visible = () => document.visibilityState === "visible";
    const age = () => Date.now() - heard.current;
    const schedule = () => {
      clearTimeout(timer);
      if (!alive || !visible()) return;
      // Counted from the last news, whichever tab asked for them: with several
      // windows open, only one of them asks. A little chance avoids ties.
      // While it fails, less and less often.
      const delay = pollDelay(Date.now() - touched) * (1 + Math.random() * 0.06) * 2 ** Math.min(failures, 3);
      const last = Math.max(heard.current, asked);
      timer = setTimeout(poll, Math.max(500, delay - (Date.now() - last)));
    };
    const poll = async () => {
      clearTimeout(timer);
      asked = Date.now();
      if (!navigator.onLine) setSyncStatus("offline");
      else if (visible()) {
        const since = heard.current;
        // One tab at a time; those that waited use what the first one got.
        await turn(`cala-sync:${scope.current.organizationId}`, async () => {
          if (!alive || heard.current !== since) return;
          await read().then(
            () => (failures = 0),
            () => failures++,
          );
        });
      }
      // A hidden tab waits for `visibilitychange` instead of polling.
      schedule();
    };
    const touch = () => {
      // Back after a pause: look right away instead of at the slow pace.
      const slow = Date.now() - touched > 60_000;
      touched = Date.now();
      if (slow && age() > 15_000) void poll();
      else if (slow) schedule();
    };
    const back = () => {
      clearTimeout(timer);
      if (!visible()) return;
      touched = Date.now();
      if (age() > FRESH_MS) void poll();
      else schedule();
    };
    const offline = () => setSyncStatus("offline");
    const tabs = openTabLink<SyncResponse, StoreState>({
      receive: (base, response) => {
        const here = store.current;
        if (response?.organizationId !== here.organizationId) return;
        if (here.follows(base, response)) {
          apply(response, false);
        } else if (here.knows(response)) heard.current = Date.now();
        // Something in between never got here: ask, once, when someone is looking.
        else if (visible()) void read().catch(() => {});
        schedule();
      },
      give: () => store.current.share(),
    });
    link.current = tabs;
    schedule();
    window.addEventListener("pointerdown", touch, { passive: true });
    window.addEventListener("keydown", touch, { passive: true });
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    window.addEventListener("pageshow", back);
    window.addEventListener("offline", offline);
    return () => {
      alive = false;
      clearTimeout(timer);
      tabs.close();
      link.current = null;
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
      window.removeEventListener("pageshow", back);
      window.removeEventListener("offline", offline);
    };
  }, [read, apply]);
  function begin() {
    operations.current++;
    setBusy(true);
  }
  function finish() {
    operations.current--;
    setBusy(operations.current > 0);
  }
  async function command(input: Record<string, unknown>) {
    if (!navigator.onLine) {
      const message =
        "Sin conexión. Vuelve a conectarte antes de guardar; este cambio no se ha enviado.";
      notify(message, "error");
      throw Error(message);
    }
    begin();
    // Covers the write and the view refresh that follows it.
    const endActivity = beginActivity("save", "Guardando cambios…");
    const body = JSON.stringify({
      organizationId: scope.current.organizationId,
      propertyId: scope.current.propertyId,
      ...input,
    });
    const key = pending.current.get(body) ?? crypto.randomUUID();
    pending.current.set(body, key);
    const ticket = ++sequence.current;
    const base = store.current.cursor;
    try {
      const { sync, ...result } = await api<CommandResult & { sync?: SyncResponse }>(
        "/api/commands",
        {
          method: "POST",
          headers: {
            "Idempotency-Key": key,
            // The answer brings the changes too: no second request.
            ...(base
              ? {
                  "X-Cala-Cursor": base,
                  "X-Cala-Fingerprint": store.current.fingerprint ?? "",
                }
              : {}),
          },
          body,
        },
        false,
      );
      pending.current.delete(body);
      try {
        if (sync) accept(sync, ticket, base);
        else await refresh();
      } catch {
        notify(
          "Cambios guardados. No pudimos actualizar la vista; recarga para verlos.",
          "warning",
        );
        return result;
      }
      notify(
        result.warning ?? result.message,
        result.warning ? "warning" : "success",
      );
      return result;
    } catch (e) {
      if (
        (e as { status?: number }).status &&
        (e as { status: number }).status < 500
      )
        pending.current.delete(body);
      const message = e instanceof Error ? e.message : "No se pudo guardar.";
      notify(message, "error");
      throw e;
    } finally {
      endActivity();
      finish();
    }
  }
  async function select(organizationId: string, propertyId?: string) {
    const remember = (next: Snapshot) => {
      scope.current = {
        organizationId: next.currentOrganizationId,
        propertyId: next.currentPropertyId,
      };
      setData(next);
      browserPreferences.setItem("cala-scope", JSON.stringify(scope.current));
    };
    if (organizationId === scope.current.organizationId) {
      // Every property of the workspace is already in memory.
      remember(store.current.snapshot(propertyId));
      return;
    }
    if (!navigator.onLine) {
      notify(
        "Conéctate para cambiar de propiedad y cargar sus datos actuales.",
        "error",
      );
      return;
    }
    begin();
    try {
      const other = new WorkspaceStore();
      other.apply(
        await syncStore(other, organizationId, {
          kind: "load",
          label: "Cambiando de propiedad…",
        }),
      );
      applied.current = ++sequence.current;
      store.current = other;
      heard.current = Date.now();
      identify({ userId: other.userId, organizationId: other.organizationId! });
      remember(other.snapshot(propertyId));
      setSyncStatus("synced");
      setSyncError("");
      setLastRefreshedAt(Date.now());
    } catch (e) {
      notify(
        e instanceof Error ? e.message : "No se pudo cambiar de propiedad.",
        "error",
      );
    } finally {
      finish();
    }
  }
  return (
    <WorkspaceContext.Provider
      value={{
        data,
        refresh,
        command,
        select,
        notify,
        can: (p) => data.permissions.includes(p),
        busy,
        syncStatus,
        syncError,
        lastRefreshedAt,
      }}
    >
      {children}
      {toast && (
        <div
          className={`toast ${toast.kind}`}
          role={toast.kind === "error" ? "alert" : "status"}
        >
          <span>{toast.message}</span>
          <button onClick={() => setToast(null)} aria-label="Cerrar aviso">
            ×
          </button>
        </div>
      )}
    </WorkspaceContext.Provider>
  );
}
