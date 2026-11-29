/** What every answer of the Worker carries (static pages: scripts/cloudflare-static.mjs). */
export const PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), midi=()";

const everywhere: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": PERMISSIONS_POLICY,
};
// Data, never a page: nothing in it may run, be framed or be read by other sites.
const data: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Cache-Control": "no-store",
};

/** Adds the ones the answer does not already have. */
export function secured(response: Response, pathname: string) {
  const out = new Response(response.body, response);
  const add = (headers: Record<string, string>) => {
    for (const [name, value] of Object.entries(headers)) if (!out.headers.has(name)) out.headers.set(name, value);
  };
  add(everywhere);
  if (pathname.startsWith("/api/")) add(data);
  return out;
}

/** Image services nobody here uses: they would make the server fetch addresses. */
export const closed = (pathname: string) => /^\/(_next\/image|cdn-cgi)([/\\]|$)/.test(pathname);
