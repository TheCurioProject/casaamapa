import type { AnchorHTMLAttributes } from "react";

/**
 * Plain link between the public pages: they are static files, so the browser
 * just opens the next one (next/link would ask the server for it twice).
 */
export default function SiteLink({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  return <a href={href} {...props} />;
}
