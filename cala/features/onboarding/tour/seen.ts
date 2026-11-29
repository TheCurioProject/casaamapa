import { browserPreferences } from "@/cala/lib/browser-preferences";
import { api } from "@/cala/features/workspace/context";

type Person = { id: string; assistantCompleted?: boolean };
const seenHere = (id: string) => (browserPreferences.getItem("cala-tour") ?? "").split(",").includes(id);

/** The welcome guide opens by itself once per person, on any device. */
export const needsTour = (user: Person) => !user.assistantCompleted && !seenHere(user.id);

/** Kept in the account; this browser remembers too, in case that fails. */
export function markTourSeen(user: Person) {
  if (!seenHere(user.id)) {
    const before = (browserPreferences.getItem("cala-tour") ?? "").split(",").filter(Boolean);
    browserPreferences.setItem("cala-tour", [...before.slice(-9), user.id].join(","));
  }
  if (user.assistantCompleted) return;
  void api("/api/session", { method: "POST", body: JSON.stringify({ action: "assistant_complete" }) }, false).catch(
    () => {},
  );
}
