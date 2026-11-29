import type { Snapshot } from "@/cala/domain/model";
import { assembleSnapshot, pieces, type SyncRows, type SyncUser } from "./build";

/** Answer of pms_sync: the whole workspace, or only what changed. */
export interface SyncResponse {
  organizationId: string;
  full: boolean;
  fingerprint: string;
  cursor: string;
  writable: boolean;
  /** "<unread>:<newest>" of the notification bell. */
  bell: string;
  role: string;
  user: SyncUser;
  /** Only while CALA's team has something to say. */
  notices?: NonNullable<Snapshot["notices"]>;
  tables: Record<string, { ids?: string[]; rows: Record<string, unknown>[] }>;
}

/** What one tab hands to another that opens (never written to disk). */
export interface StoreState {
  last: Omit<SyncResponse, "tables">;
  tables: Map<string, Map<string, Record<string, unknown>> | Record<string, unknown>[]>;
}

/**
 * Whether the moment of `newer` already includes everything `older` had seen.
 * A cursor is a Postgres snapshot (xmin:xmax:in-progress@time); null when one
 * of them cannot be read.
 */
export function covers(newer: string | null, older: string | null): boolean | null {
  const read = (cursor: string | null) => {
    const m = /^(\d+):(\d+):([\d,]*)@\d+$/.exec(cursor ?? "");
    return m ? { next: Number(m[2]), open: m[3] ? m[3].split(",").map(Number) : [] } : null;
  };
  const a = read(newer);
  const b = read(older);
  if (!a || !b) return null;
  return a.next >= b.next && a.open.every((x) => x >= b.next || b.open.includes(x));
}
const seconds = (cursor: string | null) => Number(cursor?.split("@")[1] ?? 0);
/** Past this, the server answers a cursor with the whole workspace. */
const CURSOR_HOURS = 15;

/** Newest audit entries kept in memory (the server sends 40 per property). */
const AUDITS = 400;

/**
 * The workspace in the browser's memory (never written to disk). Applies the
 * changes pms_sync sends and rebuilds only the parts of the Snapshot they touch:
 * everything else keeps its identity, so React does not recompute it.
 */
export class WorkspaceStore {
  private tables = new Map<string, Map<string, Record<string, unknown>> | Record<string, unknown>[]>();
  private versions = new Map<string, number>();
  private cache = new Map<string, { key: string; value: unknown }>();
  private last: Omit<SyncResponse, "tables"> | null = null;

  get cursor() {
    return this.last?.cursor ?? null;
  }
  get fingerprint() {
    return this.last?.fingerprint ?? null;
  }
  get bell() {
    return this.last?.bell ?? "";
  }

  /**
   * This answer says nothing this tab does not already know; null when their
   * order cannot be told. (With no changes in between, the latest still counts:
   * notices and the state of the plan depend on the time.)
   */
  knows(response: SyncResponse): boolean | null {
    const here = this.last?.cursor ?? null;
    const before = covers(here, response.cursor);
    const after = covers(response.cursor, here);
    if (before === null || after === null) return null;
    return before && (!after || seconds(here) > seconds(response.cursor));
  }
  /** The answer another tab got to `base` also completes what this one has. */
  follows(base: string | null, response: SyncResponse) {
    if (!this.last || this.last.organizationId !== response.organizationId || this.last.user.id !== response.user.id) return false;
    if (response.full) return covers(response.cursor, this.last.cursor) === true;
    return (
      response.fingerprint === this.last.fingerprint &&
      (base === this.last.cursor || (covers(this.last.cursor, base) === true && covers(response.cursor, this.last.cursor) === true))
    );
  }
  share(): StoreState | null {
    return this.last && Date.now() / 1000 - seconds(this.last.cursor) < CURSOR_HOURS * 3600 ? { last: this.last, tables: new Map(this.tables) } : null;
  }
  /** Starts from another tab's workspace. The server must confirm it before it is shown. */
  adopt(state: StoreState) {
    const valid =
      typeof state?.last?.cursor === "string" &&
      typeof state.last.fingerprint === "string" &&
      typeof state.last.organizationId === "string" &&
      state.tables instanceof Map &&
      [...state.tables.values()].every((t) => t instanceof Map || Array.isArray(t));
    if (!valid) return false;
    this.last = state.last;
    this.tables = state.tables;
    for (const name of state.tables.keys()) this.versions.set(name, (this.versions.get(name) ?? 0) + 1);
    return true;
  }
  get organizationId() {
    return this.last?.organizationId ?? null;
  }
  get userId() {
    return this.last?.user.id ?? "";
  }

  /** Returns whether anything on screen can have changed. */
  apply({ tables, ...meta }: SyncResponse) {
    const before = this.last;
    if (meta.full) this.tables.clear();
    for (const [name, change] of Object.entries(tables)) {
      const current = this.tables.get(name);
      if (change.ids && current instanceof Map) {
        for (const id of change.ids) current.delete(id);
        for (const row of change.rows) current.set(String(row.id), row);
      } else if (change.rows.length && typeof change.rows[0].id === "string" && name !== "team") {
        this.tables.set(name, new Map(change.rows.map((row) => [String(row.id), row])));
      } else if (change.ids) {
        this.tables.set(name, new Map(change.rows.map((row) => [String(row.id), row])));
      } else this.tables.set(name, change.rows);
      this.versions.set(name, (this.versions.get(name) ?? 0) + 1);
    }
    this.last = meta;
    return (
      meta.full ||
      Object.keys(tables).length > 0 ||
      before?.writable !== meta.writable ||
      JSON.stringify(before?.notices ?? []) !== JSON.stringify(meta.notices ?? []) ||
      // Their own name or e-mail (Mi cuenta).
      before?.user.email !== meta.user.email ||
      before?.user.metadata.name !== meta.user.metadata.name
    );
  }

  private rows(name: string): Record<string, unknown>[] {
    const key = String(this.versions.get(name) ?? 0);
    const hit = this.cache.get("rows:" + name);
    if (hit?.key === key) return hit.value as Record<string, unknown>[];
    const table = this.tables.get(name);
    let value = table instanceof Map ? [...table.values()] : (table ?? []);
    // Same order the panel always used: by id.
    if (table instanceof Map) value.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
    if (name === "audit_logs" && value.length > AUDITS)
      value = value
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, AUDITS);
    this.cache.set("rows:" + name, { key, value });
    return value;
  }

  snapshot(propertyId?: string): Snapshot {
    if (!this.last) throw new Error("workspace not loaded");
    const rows = new Proxy({} as SyncRows, {
      get: (_, name) => this.rows(String(name)),
    });
    const parts: Record<string, unknown> = {};
    for (const [name, piece] of Object.entries(pieces)) {
      const key = piece.from.map((t) => this.versions.get(t) ?? 0).join(":") + this.last.organizationId;
      let hit = this.cache.get(name);
      if (hit?.key !== key) {
        hit = { key, value: piece.make(rows, this.last.organizationId) };
        this.cache.set(name, hit);
      }
      parts[name] = hit.value;
    }
    return assembleSnapshot(parts as Partial<Snapshot>, rows, { ...this.last, propertyId });
  }
}
