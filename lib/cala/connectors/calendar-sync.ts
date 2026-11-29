import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { DomainError } from "@/cala/domain/shared/errors";
import { bookedEvents, fetchCalendar, parseOtaCalendar } from "./ical-feed";
import { serviceRpc } from "@/lib/cala/service-rpc";

export interface SyncResult {
  ok: boolean;
  error?: string;
  events?: number;
  active?: number;
  created?: number;
  updated?: number;
  released?: number;
  /** OTA availability marks ("Airbnb (Not available)") that were not imported. */
  ignored?: number;
  /** Dates the OTA repeated back from a CALA retreat; never imported as blocks. */
  echoed?: number;
  conflicts?: { code: string; arrival: string; departure: string; source: string }[];
}
type LinkRow = { id: string; url: string; property_id: string; last_sync_at: string | null };

// New tables are outside the generated Database types.
export const untyped = (client: unknown) => client as SupabaseClient;

/** Downloads one OTA calendar and applies it. Errors are recorded, never thrown. */
export async function syncCalendarLink(linkId: string): Promise<SyncResult> {
  const admin = untyped(supabaseAdminClient());
  const { data: rows, error } = await admin.rpc("pms_service_calendar_links", {
    only_link: linkId,
  });
  if (error || !rows?.length)
    throw new DomainError("NOT_FOUND", "La conexión de calendario ya no existe.", 404);
  return applyLink(admin, rows[0] as LinkRow);
}

async function applyLink(admin: SupabaseClient, link: LinkRow): Promise<SyncResult> {
  let events: unknown = [];
  let failure: string | null = null;
  let ignored = 0;
  try {
    const all = parseOtaCalendar(await fetchCalendar(link.url));
    // Only real bookings close dates. Availability marks are dropped here, so
    // blocks a previous sync created from them are released by the apply step.
    const booked = bookedEvents(all);
    ignored = all.filter((e) => !e.cancelled).length - booked.filter((e) => !e.cancelled).length;
    // `confirmed` keeps real OTA bookings apart from echoes of retreat dates.
    events = booked.map(({ uid, arrival, departure, cancelled, confirmed }) => ({ uid, arrival, departure, cancelled, confirmed }));
  } catch (e) {
    failure = e instanceof DomainError ? e.message : "No pudimos leer el calendario.";
  }
  const { data, error } = await admin.rpc("pms_service_calendar_apply", {
    link: link.id,
    events,
    failure,
  });
  if (error) return { ok: false, error: "No pudimos guardar el calendario. Inténtalo de nuevo." };
  return { ...(data as SyncResult), ignored };
}

type ClaimedLink = { id: string; url: string; hash: string | null };

/** Same bookings → same hash (OTAs stamp every download with the time). */
export async function calendarHash(text: string) {
  const stable = text.replace(/^(DTSTAMP|LAST-MODIFIED|CREATED|PRODID|X-PUBLISHED-TTL|REFRESH-INTERVAL)[^\n]*\n/gim, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stable));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Cron: a batch of calendars, oldest first. The database hands each one to a
 * single run, so several cron jobs can work at the same time. Downloads run in
 * parallel, unchanged calendars are not even parsed, and everything is saved
 * with one request: about 14 requests for 12 calendars.
 */
export async function syncCalendarBatch(options: { max?: number; every?: number } = {}) {
  const claimed = await serviceRpc<ClaimedLink[]>("pms_service_calendar_claim", {
    max_items: options.max ?? 12,
    every_seconds: options.every ?? 300,
  });
  if (!claimed?.length) return { claimed: 0 };
  const items: Record<string, unknown>[] = [];
  const queue = [...claimed];
  // Workers open up to 6 connections at once.
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let link = queue.shift(); link; link = queue.shift()) {
        try {
          const text = await fetchCalendar(link.url);
          const hash = await calendarHash(text);
          if (link.hash === hash) items.push({ id: link.id, unchanged: true });
          else
            items.push({
              id: link.id,
              hash,
              events: bookedEvents(parseOtaCalendar(text)).map(({ uid, arrival, departure, cancelled, confirmed }) => ({ uid, arrival, departure, cancelled, confirmed })),
            });
        } catch (e) {
          items.push({ id: link.id, failure: e instanceof DomainError ? e.message : "No pudimos leer el calendario." });
        }
      }
    }),
  );
  const result = await serviceRpc<Record<string, number>>("pms_service_calendar_apply_batch", { items });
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
