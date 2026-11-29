"use client";
/**
 * Moves between sections of the panel without asking the server for anything:
 * the whole panel is already loaded, so the address changes with the History
 * API (Next keeps usePathname/useSearchParams in step with it).
 */
export function canonical(href: string) {
  const url = new URL(href, window.location.href);
  if (!url.pathname.endsWith("/") && !url.pathname.split("/").pop()?.includes("."))
    url.pathname += "/";
  return url;
}
export const insidePanel = (url: URL) =>
  url.origin === window.location.origin &&
  url.pathname.startsWith("/admin/") &&
  !url.pathname.startsWith("/admin/login/");

export function goTo(href: string, options: { replace?: boolean } = {}) {
  const url = canonical(href);
  if (!insidePanel(url)) {
    window.location.assign(url.href);
    return;
  }
  const target = url.pathname + url.search + url.hash;
  if (target === window.location.pathname + window.location.search + window.location.hash) return;
  if (options.replace) window.history.replaceState(null, "", target);
  else window.history.pushState(null, "", target);
}

/** Drop-in for next/navigation's router inside the panel. */
const router = {
  push: (href: string) => goTo(href),
  replace: (href: string) => goTo(href, { replace: true }),
  refresh: () => window.location.reload(),
  back: () => window.history.back(),
};
export const usePanelRouter = () => router;
