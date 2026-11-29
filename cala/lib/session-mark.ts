/**
 * Tells the other tabs of this browser that the session changed. It is only a
 * notice kept in localStorage (who entered, or that they left): every request
 * is still decided by the server.
 *
 *   in:<time>           someone just signed in (their panel has not opened yet)
 *   as:<person>:<time>  whose panel is open, and since which sign-in
 *   out:<time>          signed out
 */
const KEY = "cala-session";
export type SessionMark = { state: "in" | "as" | "out"; person: string; time: string };

const write = (value: string) => {
  try {
    window.localStorage.setItem(KEY, value);
  } catch {
    /* without storage, each tab finds out with its next request */
  }
};
export const announceSignIn = () => write(`in:${Date.now()}`);
export const announceSignOut = () => write(`out:${Date.now()}`);
export function announcePerson(person: string) {
  const now = sessionMark();
  if (now?.state === "as" && now.person === person) return;
  write(`as:${person}:${now?.state === "in" ? now.time : Date.now()}`);
}

export function parseMark(value: string | null): SessionMark | null {
  const match = /^(in|out)():(\d+)$/.exec(value ?? "") ?? /^(as):([^:]+):(\d+)$/.exec(value ?? "");
  return match ? { state: match[1] as SessionMark["state"], person: match[2], time: match[3] } : null;
}
export function sessionMark() {
  try {
    return parseMark(window.localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

/** Runs when another tab changes the session, and when this one comes back to the screen. */
export function onSessionMark(listen: (mark: SessionMark) => void) {
  const check = () => {
    const mark = sessionMark();
    if (mark) listen(mark);
  };
  const stored = (event: StorageEvent) => event.key === KEY && check();
  window.addEventListener("storage", stored);
  // A tab that was asleep (or kept by the Back button) hears nothing meanwhile.
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", check);
  return () => {
    window.removeEventListener("storage", stored);
    window.removeEventListener("pageshow", check);
    document.removeEventListener("visibilitychange", check);
  };
}

/** Right away, or as soon as someone looks at this tab: a hidden one asks for nothing. */
export function whenVisible(work: () => void) {
  if (document.visibilityState === "visible") return work();
  const run = () => {
    if (document.visibilityState !== "visible") return;
    document.removeEventListener("visibilitychange", run);
    work();
  };
  document.addEventListener("visibilitychange", run);
}
