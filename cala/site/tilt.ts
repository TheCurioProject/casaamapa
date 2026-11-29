"use client";
import { useEffect, type RefObject } from "react";

/** A device that leans towards the pointer, with inertia (mouse only). */
export function useTilt(areaRef: RefObject<HTMLElement | null>, deviceRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = deviceRef.current;
    const area = areaRef.current;
    if (!el || !area || !window.matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)").matches) return;
    let frame = 0;
    let last = 0;
    const goal = { x: 0, y: 0 };
    const now = { x: 0, y: 0 };
    const step = (stamp: number) => {
      // Same feel at 30, 60 or 120 Hz: it settles in about a quarter of a second.
      const ease = 1 - Math.exp(-Math.min(0.05, (stamp - last) / 1000 || 0.016) * 10);
      last = stamp;
      now.x += (goal.x - now.x) * ease;
      now.y += (goal.y - now.y) * ease;
      // Direct transforms: a variable here would restyle the whole phone.
      el.style.transform = `perspective(1400px) rotateY(${(now.x * 9 - 5).toFixed(2)}deg) rotateX(${(2 - now.y * 6).toFixed(2)}deg) rotateZ(-1.5deg)`;
      const glare = el.querySelector<HTMLElement>(".phone-glare");
      if (glare) glare.style.transform = `translateX(${(now.x * 14 + 6).toFixed(2)}%)`;
      frame = Math.abs(goal.x - now.x) + Math.abs(goal.y - now.y) > 0.004 ? requestAnimationFrame(step) : 0;
    };
    const aim = (x: number, y: number) => {
      goal.x = x;
      goal.y = y;
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(step);
      }
    };
    const move = (e: PointerEvent) =>
      aim((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
    const leave = () => aim(0, 0);
    area.addEventListener("pointermove", move, { passive: true });
    area.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerleave", leave);
    };
  }, [areaRef, deviceRef]);
}
