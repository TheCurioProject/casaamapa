import { setSchoolYears } from "@/cala/domain/calendar/seasons";

/**
 * The official school holidays in this browser: remembered, and asked for once
 * a week (once a day while there are none). Without them the rules answer.
 */
const KEY = "cala.school-years";
const DAY = 86_400_000;

function remembered(): { at: number; years: unknown[] } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return saved && typeof saved.at === "number" && Array.isArray(saved.years) ? saved : null;
  } catch {
    return null;
  }
}

/** What is already here, before the first calendar is drawn. */
export function recallSchoolYears() {
  if (typeof window === "undefined") return;
  const saved = remembered();
  if (saved) setSchoolYears(saved.years);
}

/** Asks if it is time. True when a season changed and the screen must be drawn again. */
export async function refreshSchoolYears(): Promise<boolean> {
  const saved = remembered();
  const age = saved ? Date.now() - saved.at : Infinity;
  if (age >= 0 && age < (saved?.years.length ? 7 : 1) * DAY) return false;
  try {
    const response = await fetch("/api/cala/temporadas/", { signal: AbortSignal.timeout(15_000) });
    const { years } = (await response.json()) as { years: unknown };
    if (!response.ok || !Array.isArray(years)) return false;
    try {
      localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), years }));
    } catch {
      /* storage unavailable */
    }
    return setSchoolYears(years);
  } catch {
    return false;
  }
}
