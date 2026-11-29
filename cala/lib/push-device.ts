import { identity } from "./tabs";

/** The service worker that receives this device's alerts. */
export async function registration() {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration("/admin/")) ?? null;
}

const OWNER_KEY = "cala-push";
/** Whose alerts this device receives. */
export function ownAlerts() {
  const here = identity();
  try {
    if (here) localStorage.setItem(OWNER_KEY, here.userId);
  } catch {
    /* without storage, signing out still turns them off */
  }
}

/** This device stops receiving alerts (the server forgets it with the next one). */
export async function dropAlerts() {
  const off = (async () => {
    const subscription = await (await registration())?.pushManager?.getSubscription();
    await subscription?.unsubscribe();
    localStorage.removeItem(OWNER_KEY);
  })().catch(() => {});
  // Leaving never waits for the browser's push service.
  await Promise.race([off, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

/** The alerts someone else left on in this browser are turned off. Returns whether they were. */
export async function dropOthersAlerts() {
  const here = identity();
  let owner: string | null = null;
  try {
    owner = localStorage.getItem(OWNER_KEY);
  } catch {
    return false;
  }
  if (!here || !owner || owner === here.userId) return false;
  await dropAlerts();
  return true;
}
