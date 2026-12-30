/** Dates any year can be asked for, with no list to keep up to date. */
export const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** Easter Sunday (Gregorian; Meeus/Jones/Butcher). */
export function easter(y: number) {
  const a = y % 19,
    b = Math.floor(y / 100),
    c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return iso(y, Math.floor(n / 31), (n % 31) + 1);
}

/** The nth Monday of a month. */
function monday(y: number, m: number, nth: number) {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return iso(y, m, 1 + ((8 - first) % 7) + (nth - 1) * 7);
}

// The three holidays Mexico's labour law moves to a Monday (art. 74).
export const constitutionDay = (y: number) => monday(y, 2, 1);
export const juarezDay = (y: number) => monday(y, 3, 3);
export const revolutionDay = (y: number) => monday(y, 11, 3);
