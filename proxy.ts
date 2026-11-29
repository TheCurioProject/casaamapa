import createMiddleware from "next-intl/middleware";
import { NextResponse, type NextRequest } from "next/server";
import { routing } from "./i18n/routing";

const intlMiddleware = createMiddleware(routing);

/** CALA: the admin panel, its password reset and the embeddable calendar. */
const CALA = /^\/(admin|cala)(\/|$)/;

export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // CALA signs in with Supabase on its own and its URLs end in "/".
  if (CALA.test(pathname)) return NextResponse.next();
  // next.config skips the automatic trailing-slash redirects for CALA; the
  // public site keeps a single URL per page.
  if (pathname.length > 1 && pathname.endsWith("/")) {
    // A plain URL: NextURL would put the slash back.
    const url = new URL(request.url);
    url.pathname = pathname.replace(/\/+$/, "");
    return NextResponse.redirect(url, 308);
  }
  return intlMiddleware(request);
}

export const config = {
  // Static files and metadata routes must keep their root URL. Localizing
  // /icon.svg, /robots.txt, or /sitemap.xml sends them to nonexistent pages.
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
