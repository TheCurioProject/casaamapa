"use client";
const KEY = "cala-chunk-reload";
/**
 * A tab left open during a deploy asks for code files that no longer exist:
 * reload once and it continues with the new version.
 */
export function watchStaleChunks() {
  const check = (reason: unknown) => {
    const text = `${(reason as { name?: string })?.name ?? ""} ${(reason as { message?: string })?.message ?? reason ?? ""}`;
    if (!/ChunkLoadError|Loading (CSS )?chunk|dynamically imported module/i.test(text)) return;
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
    window.location.reload();
  };
  const onError = (e: ErrorEvent) => check(e.error ?? e.message);
  const onRejection = (e: PromiseRejectionEvent) => check(e.reason);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
