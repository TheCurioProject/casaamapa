"use client";
import { useEffect, useRef } from "react";

/**
 * How often an open panel asks what changed. Someone working sees changes
 * within seconds; a forgotten window slows down, a hidden one stops.
 */
export function pollDelay(idleMs: number) {
  if (idleMs < 60_000) return 15_000;
  if (idleMs < 5 * 60_000) return 30_000;
  if (idleMs < 30 * 60_000) return 60_000;
  if (idleMs < 2 * 3600_000) return 120_000;
  return 300_000;
}
/** For a screen with its own pace (a step that waits for something). */
export function paceDelay(base: number, idleMs: number) {
  return idleMs < 3 * 60_000 ? base : Math.max(base, pollDelay(idleMs));
}

/** Repeats `work` every `base` ms (0: never) only while someone can see it. */
export function usePolling(work: () => unknown, base: number) {
  const run = useRef(work);
  useEffect(() => {
    run.current = work;
  });
  useEffect(() => {
    if (!base) return;
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    let last = Date.now();
    let touched = Date.now();
    const visible = () => document.visibilityState === "visible";
    const schedule = () => {
      clearTimeout(timer);
      if (alive && visible()) timer = setTimeout(tick, paceDelay(base, Date.now() - touched));
    };
    const tick = async () => {
      clearTimeout(timer);
      last = Date.now();
      if (navigator.onLine) await Promise.resolve(run.current()).catch(() => {});
      schedule();
    };
    /** Someone is back: at once if it is overdue, otherwise at the normal pace. */
    const back = () => {
      if (!visible()) return clearTimeout(timer);
      touched = Date.now();
      if (Date.now() - last >= base) void tick();
      else schedule();
    };
    const touch = () => {
      if (Date.now() - touched > 3 * 60_000) back();
      touched = Date.now();
    };
    schedule();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pointerdown", touch, { passive: true });
    window.addEventListener("keydown", touch, { passive: true });
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
    };
  }, [base]);
}
