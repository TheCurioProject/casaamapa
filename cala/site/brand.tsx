import type { CSSProperties } from "react";
import Link from "./site-link";

const COVE =
  "M318 72 C236 62 153 83 98 135 C44 186 34 263 59 328 C87 402 157 445 233 437 C291 431 347 405 390 365 C427 330 454 285 461 239 C467 200 446 164 411 153 C381 144 354 155 329 178 L268 235 C244 258 210 270 181 256 C146 240 135 196 158 165 C177 139 210 127 245 128 C283 130 314 111 328 82 C333 72 328 73 318 72 Z M398 235 C393 272 370 307 340 335 C309 363 271 381 234 386 C188 392 146 367 128 326 C116 299 117 269 130 246 C140 270 157 288 180 299 C224 320 274 305 311 270 L365 220 C377 209 391 212 398 222 C400 225 400 231 398 235 Z";

/** CALA isotype (the cove). */
export function Mark({ className, title }: { className?: string; title?: string }) {
  return (
    <svg
      className={className}
      viewBox="24 52 452 400"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        d={COVE}
      />
    </svg>
  );
}

const glyphs = {
  check: "M5 13l4.5 4.5L19 7",
  double: "M2 13l4.5 4.5L16 7M10.5 15.5l2 2L22 7",
  up: "M12 19V5M6 11l6-6 6 6",
  plus: "M12 5v14M5 12h14",
};

/** Small signs drawn by us: characters outside the typeface are slow to find
 *  and look different on every device. */
export function Glyph({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg className="glyph" viewBox="0 0 24 24" aria-hidden="true">
      <path d={glyphs[name]} />
    </svg>
  );
}

/**
 * The isotype as a nautical chart: depth bands around the cove, drawn on
 * scroll. Each band is its own layer, so the swell only changes opacity.
 */
export function CoveChart() {
  const box = "-60 -40 620 580";
  const outline = COVE.slice(0, COVE.indexOf("Z") + 1);
  return (
    <div className="cove-chart" aria-hidden="true">
      {[5, 4, 3, 2, 1].map((n) => (
        <svg key={n} className="depth" viewBox={box} style={{ "--n": n } as CSSProperties}>
          <path d={outline} strokeWidth={n * 46} />
        </svg>
      ))}
      <svg viewBox={box}>
        <path className="fill" fillRule="evenodd" d={COVE} />
        <path className="ink" d={COVE} pathLength="100" />
      </svg>
    </div>
  );
}

export function Brand({ href = "/", label = "CALA, inicio" }: { href?: string; label?: string }) {
  return (
    <Link href={href} className="brand" aria-label={label}>
      <Mark />
      <span>CALA</span>
    </Link>
  );
}
