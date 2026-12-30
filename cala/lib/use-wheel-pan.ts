"use client";
import { useEffect, type RefObject } from "react";

/**
 * With the pointer over `area`, a vertical wheel (mouse or trackpad) pans the
 * scroller sideways; anywhere else the page scrolls as usual. Sideways trackpad
 * swipes and Shift+wheel stay native and Ctrl/⌘+wheel (zoom) is left alone.
 * Mouse notches glide; small trackpad deltas apply directly.
 */
export function useWheelPan(
  scroller: RefObject<HTMLElement | null>,
  area: string,
  /** False while the scroller is not on screen yet. */
  ready = true,
) {
  useEffect(() => {
    const el = scroller.current;
    if (!el || !ready) return;
    let target: number | null = null;
    let raf: number | null = null;
    // Where the glide last left the scroll: when days are added before the
    // view or dropped, the position jumps and the target follows it.
    let last = 0;
    const follow = () => {
      if (target === null) return;
      const drift = el.scrollLeft - last;
      if (Math.abs(drift) > 2) target += drift;
    };
    const glide = () => {
      raf = null;
      if (target === null) return;
      follow();
      target = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, target));
      // Whole-pixel steps: Safari rounds scrollLeft and would stall below 1px.
      const gap = target - el.scrollLeft;
      if (Math.abs(gap) < 1.5) {
        el.scrollLeft = target;
        target = null;
        return;
      }
      el.scrollLeft += Math.sign(gap) * Math.max(1, Math.abs(gap) * 0.3);
      last = el.scrollLeft;
      raf = requestAnimationFrame(glide);
    };
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (!(e.target as Element).closest?.(area)) return;
      if (el.scrollWidth <= el.clientWidth + 1) return;
      e.preventDefault();
      const unit =
        e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? el.clientWidth : 1;
      const delta = e.deltaY * unit;
      if (Math.abs(delta) < 40 && target === null) {
        el.scrollLeft += delta;
        return;
      }
      if (target === null) target = el.scrollLeft;
      else follow();
      target += delta;
      last = el.scrollLeft;
      if (raf === null) raf = requestAnimationFrame(glide);
    };
    // A drag on the scrollbar or a native swipe cancels the glide.
    const stop = () => {
      target = null;
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("pointerdown", stop);
    el.addEventListener("touchstart", stop, { passive: true });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("pointerdown", stop);
      el.removeEventListener("touchstart", stop);
      stop();
    };
  }, [scroller, area, ready]);
}
