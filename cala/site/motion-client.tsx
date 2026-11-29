"use client";
import { useEffect } from "react";

/* One IntersectionObserver per margin, shared by the whole page. */
type Listener = (visible: boolean) => void;
const observers = new Map<string, { io: IntersectionObserver; targets: WeakMap<Element, Listener> }>();

export function observe(el: Element, margin: string, listener: Listener) {
  let entry = observers.get(margin);
  if (!entry) {
    const targets = new WeakMap<Element, Listener>();
    const io = new IntersectionObserver(
      (list) => list.forEach((e) => targets.get(e.target)?.(e.isIntersecting)),
      { rootMargin: margin },
    );
    entry = { io, targets };
    observers.set(margin, entry);
  }
  const { io, targets } = entry;
  targets.set(el, listener);
  io.observe(el);
  return () => {
    io.unobserve(el);
    targets.delete(el);
  };
}

/** Writes --p (0 → 1) on each [data-scroll] block on screen, eased over time. */
function followScroll() {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const blocks = Array.from(document.querySelectorAll<HTMLElement>("[data-scroll]"), (el) => ({
    el,
    pinned: el.dataset.scroll === "pinned",
    // "drift" only moves: a variable would restyle everything inside.
    drift: el.dataset.scroll === "drift",
    top: 0,
    height: 0,
    shown: -1,
    visible: false,
  }));
  if (calm) {
    blocks.forEach(({ el, drift }) => drift || el.style.setProperty("--p", "1"));
    return () => {};
  }
  let frame = 0;
  let last = 0;
  let vh = window.innerHeight;
  // Measured on load and resize only: no layout reads while scrolling.
  const measure = () => {
    vh = window.innerHeight;
    for (const b of blocks) {
      // A drifting block is measured through its parent, which stays put.
      const box = (b.drift ? b.el.parentElement! : b.el).getBoundingClientRect();
      b.top = box.top + window.scrollY;
      b.height = box.height;
    }
  };
  const goal = (b: (typeof blocks)[number]) => {
    const y = window.scrollY - b.top;
    const ratio = b.pinned ? y / Math.max(1, b.height - vh) : (y + vh) / (b.height + vh);
    return Math.min(1, Math.max(0, ratio));
  };
  const write = (b: (typeof blocks)[number], value: number) => {
    b.shown = value;
    if (b.drift) b.el.style.transform = `translateY(${((value - 0.5) * 90).toFixed(1)}px)`;
    else b.el.style.setProperty("--p", value.toFixed(4));
  };
  const tick = (now: number) => {
    frame = 0;
    const ease = 1 - Math.exp(-Math.min(0.05, (now - last) / 1000 || 0.016) * 11);
    last = now;
    let moving = false;
    for (const b of blocks) {
      if (!b.visible) continue;
      const target = goal(b);
      const next = b.shown + (target - b.shown) * ease;
      const done = Math.abs(target - next) < 0.0006;
      if (b.shown !== target) write(b, done ? target : next);
      moving ||= !done;
    }
    if (moving) frame = requestAnimationFrame(tick);
  };
  const ask = () => {
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
  };
  measure();
  blocks.forEach((b) => write(b, goal(b)));
  const stops = blocks.map((b) =>
    observe(b.el, "10% 0px 10% 0px", (now) => {
      b.visible = now;
      if (now) ask();
    }),
  );
  // Fonts, FAQ answers and rotations move things: measure again.
  const resized = new ResizeObserver(() => {
    measure();
    ask();
  });
  resized.observe(document.body);
  window.addEventListener("scroll", ask, { passive: true });
  window.addEventListener("resize", measure);
  return () => {
    stops.forEach((stop) => stop());
    resized.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", ask);
    window.removeEventListener("resize", measure);
  };
}

/**
 * The only script behind every reveal, loop and scroll effect of the page: the
 * sections themselves are plain HTML (motion.tsx).
 */
export function Motion() {
  useEffect(() => {
    const stops: (() => void)[] = [];
    document.querySelectorAll<HTMLElement>(".reveal, .split.wait").forEach((el) => {
      const stop = observe(el, "0px 0px -10% 0px", (visible) => {
        if (!visible) return;
        el.dataset.in = "";
        stop();
      });
      stops.push(stop);
    });
    document.querySelectorAll<HTMLElement>("[data-stage]").forEach((el) =>
      stops.push(
        observe(el, "0px 0px -6% 0px", (visible) => {
          el.dataset.live = visible ? "on" : "off";
          if (visible) el.dataset.in = "";
        }),
      ),
    );
    stops.push(followScroll());
    return () => stops.forEach((stop) => stop());
  }, []);
  return null;
}
