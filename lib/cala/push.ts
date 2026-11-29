import { serviceRpc } from "./service-rpc";
import { sendPush } from "./web-push";

/**
 * Browser push for the CALA bell. The database writes one notification per
 * recipient (role-filtered); this sends each one once to every device that
 * person enabled, and forgets devices the browser has revoked.
 *
 * Needs VAPID keys (`npx web-push generate-vapid-keys`):
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:… or https://…)
 */
export function pushPublicKey() {
  return process.env.VAPID_PUBLIC_KEY?.trim() || "";
}

export function pushConfigured() {
  return Boolean(pushPublicKey() && process.env.VAPID_PRIVATE_KEY?.trim());
}

type Claimed = {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  subscriptions: { endpoint: string; p256dh: string; auth: string }[];
};

/** Sends the pending pushes. Safe to call from several places at once: the database hands each one out once. */
export async function deliverPush(options: { max?: number } = {}) {
  if (!pushConfigured()) return { sent: 0, devices: 0, gone: 0, skipped: "VAPID keys missing" };
  const vapid = {
    subject: process.env.VAPID_SUBJECT?.trim() || "mailto:no-reply@example.com",
    publicKey: pushPublicKey(),
    privateKey: process.env.VAPID_PRIVATE_KEY!.trim(),
  };
  // Small batches: one run stays well under the 50 outgoing requests of the free plan.
  const items = ((await serviceRpc("pms_service_push_claim", { max_items: options.max ?? 10 })) ?? []) as Claimed[];
  if (!items.length) return { sent: 0, devices: 0, gone: 0 };
  const delivered = new Set<string>();
  const gone = new Set<string>();
  await Promise.all(
    items.flatMap((item) =>
      item.subscriptions.slice(0, 3).map(async (device) => {
        try {
          const response = await sendPush(
            device,
            JSON.stringify({ id: item.id, kind: item.kind, title: item.title, body: item.body, url: item.url ?? "/admin/inicio/" }),
            vapid,
            { ttl: 6 * 60 * 60, urgency: item.kind === "payment.review" ? "high" : "normal" },
          );
          // 404/410: the browser dropped this subscription (permission removed, app uninstalled).
          if (response.status === 404 || response.status === 410) gone.add(device.endpoint);
          else if (response.ok) delivered.add(device.endpoint);
          else console.error("[Push] delivery failed", response.status);
          await response.body?.cancel();
        } catch (error) {
          console.error("[Push] delivery failed", (error as Error).message);
        }
      }),
    ),
  );
  if (delivered.size || gone.size)
    await serviceRpc("pms_service_push_report", { delivered: [...delivered], gone: [...gone] });
  return { sent: items.length, devices: delivered.size, gone: gone.size };
}

/** For route handlers: never lets a push problem affect the response. */
export async function deliverPushQuietly() {
  try {
    await deliverPush();
  } catch (error) {
    console.error("[Push]", error);
  }
}
