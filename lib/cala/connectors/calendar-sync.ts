import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { DomainError } from "@/cala/domain/shared/errors";
import { fetchCalendar, parseOtaCalendar } from "./ical-feed";
import { serviceRpc } from "@/lib/cala/service-rpc";

export interface SyncResult {
  ok: boolean;
  error?: string;
  retryAfter?: number;
  events?: number;
  active?: number;
  created?: number;
  updated?: number;
  released?: number;
  /** OTA availability marks ("Airbnb (Not available)") that closed dates in CALA. */
  closed?: number;
  /** The marks that did not: houses with rooms, rules a year ahead or turned off. */
  ignored?: number;
  /** Dates the OTA repeated back from a CALA retreat; never imported as blocks. */
  echoed?: number;
  /** The channel sent an empty calendar: the dates stay until it is confirmed. */
  held?: boolean;
  conflicts?: { code: string; arrival: string; departure: string; source: string }[];
}
type ClaimedLink = { id: string; url: string; hash: string | null; claimedAt: string };
type ParsedFeed = ReturnType<typeof parseOtaCalendar>;

export const untyped = (client: unknown) => client as SupabaseClient;

/** What the database needs of each event; `closed` sets availability marks apart. */
const feedItems = (all: ParsedFeed) =>
  all.map(({ uid, arrival, departure, cancelled, confirmed, guestName, externalCode, kind }) => ({
    uid, arrival, departure, cancelled, confirmed, guestName, externalCode,
    ...(kind === "unavailable" ? { closed: true } : {}),
  }));

const downloadFailure = (error: unknown) => error instanceof DomainError ? error.message : "No pudimos leer el calendario.";

/** Downloads one OTA calendar (or uses the snapshot just validated on connect). */
export async function syncCalendarLink(linkId: string, checked?: { url: string; feed: ParsedFeed }): Promise<SyncResult> {
  const link = await serviceRpc<ClaimedLink | { retryAfter: number } | null>("pms_service_calendar_claim_one", { link: linkId, expected_url: checked?.url ?? null });
  const busy = { ok: false, error: "La conexión cambió o ya se está sincronizando. Vuelve a cargar su estado en un momento." };
  if (!link) return busy;
  if ("retryAfter" in link)
    return { ok: false, retryAfter: link.retryAfter, error: `Espera ${link.retryAfter} s para volver a sincronizar este calendario.` };

  const lease = { id: link.id, claimedAt: link.claimedAt };
  let item: Record<string, unknown>;
  try {
    const snapshot = checked?.url === link.url ? checked.feed : parseOtaCalendar(await fetchCalendar(link.url));
    item = { ...lease, events: feedItems(snapshot) };
  } catch (error) {
    item = { ...lease, failure: downloadFailure(error) };
  }
  const { data, error } = await untyped(supabaseAdminClient()).rpc("pms_service_calendar_commit", { item });
  if (error) return { ok: false, error: "No pudimos guardar el calendario. Inténtalo de nuevo." };
  const result = data as SyncResult & { stale?: boolean };
  return result.stale ? busy : result;
}

/** Same bookings → same hash (OTAs stamp every download with the time). */
export async function calendarHash(text: string) {
  const stable = text.replace(/^(DTSTAMP|LAST-MODIFIED|CREATED|PRODID|X-PUBLISHED-TTL|REFRESH-INTERVAL)[^\n]*\n/gim, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ota-snapshot-v4\n${stable}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Cron: a batch of calendars, oldest first. The database hands each one to a
 * single run, so several cron jobs can work at the same time. Downloads run in
 * parallel, unchanged calendars are not even parsed, and everything is saved
 * with one request: about 14 requests for 12 calendars.
 */
export async function syncCalendarBatch(options: { max?: number; every?: number } = {}) {
  const claimed = await serviceRpc<ClaimedLink[]>("pms_service_calendar_claim_leased", {
    max_items: options.max ?? 12,
    every_seconds: options.every ?? 300,
  });
  if (!claimed?.length) return { claimed: 0 };
  const items: Record<string, unknown>[] = [];
  const queue = [...claimed];
  // Leave one of the Worker’s six simultaneous connections free.
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let link = queue.shift(); link; link = queue.shift()) {
        const lease = { id: link.id, claimedAt: link.claimedAt };
        try {
          const text = await fetchCalendar(link.url);
          const hash = await calendarHash(text);
          if (link.hash === hash) items.push({ ...lease, hash, unchanged: true });
          else
            items.push({
              ...lease,
              hash,
              events: feedItems(parseOtaCalendar(text)),
            });
        } catch (e) {
          items.push({ ...lease, failure: downloadFailure(e) });
        }
      }
    }),
  );
  const result = await serviceRpc<Record<string, number>>("pms_service_calendar_apply_leased_batch", { items });
  return { claimed: claimed.length, ...result };
}

/** Records that an OTA (or anyone holding the link) downloaded an export feed. */
export async function recordFeedFetch(token: string, agent: string) {
  try {
    await untyped(supabaseAdminClient()).rpc("pms_service_feed_touch", {
      token,
      agent: agent.slice(0, 300),
    });
  } catch {
    /* tracking must never break the feed */
  }
}
