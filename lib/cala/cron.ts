import { isCronAuthorized } from "@/lib/cronAuth";
import { runAccountPurges } from "./account-purge";
import { syncCalendarBatch } from "./connectors/calendar-sync";
import { deliverReplies } from "./connectors/smtp";
import { deliverGuestMail } from "./guest-mail";
import { deliverPush } from "./push";
import { purgeReservationTrash } from "./reservation-trash";
import { searchSeasons } from "./seasons";
import { serviceRpc } from "./service-rpc";

/**
 * Scheduled work, without Next.js: on Cloudflare the Worker calls it directly
 * (cloudflare-worker.mjs); elsewhere the routes in src/app/api/cron do. Batches
 * are small so one run fits the free plan; run it often instead.
 */
const denied = () => Response.json({ error: "Unauthorized" }, { status: 401 });
const failed = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

/**
 * A batch of OTA calendars and the OTA replies left in the queue. Several
 * identical cron jobs can run at once: each takes different calendars.
 * `?max=` changes the batch (12 fits the free plan).
 */
export async function calendarCron(request: Request) {
  if (!isCronAuthorized(request)) return denied();
  const max = Math.min(Math.max(Number(new URL(request.url).searchParams.get("max")) || 12, 1), 40);
  const calendars = await syncCalendarBatch({ max }).catch(failed);
  const replies = await deliverReplies({ max: 3 }).catch(failed);
  return Response.json({ success: true, calendars, replies });
}

/** Guest e-mails that are due, phone notifications, the trash and housekeeping. */
export async function mailCron(request: Request) {
  if (!isCronAuthorized(request)) return denied();
  const guestMail = await deliverGuestMail({ max: 5 }).catch(failed);
  const push = await deliverPush({ max: 8 }).catch(failed);
  const trash = await purgeReservationTrash().catch(failed);
  // Keeps the free database small (old change log and one-time keys).
  if (new Date().getUTCMinutes() % 15 === 0) {
    await serviceRpc("pms_service_housekeeping").catch((e) => console.error("[Cron] housekeeping", String(e)));
    // Deleted accounts whose files or sign-in could not be removed at once.
    await runAccountPurges(4).catch((e) => console.error("[Cron] account purges", String(e)));
    // Once a year, from September 1: the official dates of next year's high season.
    if (new Date().getUTCMinutes() < 15) await searchSeasons().catch((e) => console.error("[Cron] seasons", String(e)));
  }
  return Response.json({ guestMail, push, trash });
}
