"use client";
import type { AnchorHTMLAttributes, MouseEvent } from "react";
import { canonical, goTo, insidePanel } from "@/cala/lib/navigate";

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** Link inside the panel: changes section instantly, without a server request. */
export default function PanelLink({ href, onClick, target, ...props }: Props) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (target && target !== "_self") ||
      !insidePanel(canonical(href))
    )
      return;
    event.preventDefault();
    goTo(href);
  }
  return <a {...props} href={href} target={target} onClick={follow} />;
}
