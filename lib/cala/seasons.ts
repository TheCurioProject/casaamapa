import { get } from "node:https";
import { rootCertificates } from "node:tls";
import { checkSchoolYear, type SchoolYear } from "@/cala/domain/calendar/school-year";
import { addDays } from "@/cala/domain/shared/dates";
import { SEP_INTERMEDIATE } from "./sep-certificate";
import { serviceRpc } from "./service-rpc";

/**
 * Looks up next year's high season. From September 1 (four months before the
 * year ends) the guest-mail cron reads the official school calendar that covers
 * it, once: one page a year when all goes well. The page marks each day
 * (holidays, no classes…) and the dates must pass checkSchoolYear; if not, it
 * tries again in three days and the rules of seasons.ts answer meanwhile.
 *
 * One row in the database, which each browser asks for once a week
 * (/api/cala/temporadas/).
 */
const SITE = "https://calendarioescolar.sep.gob.mx";
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

type Marks = Map<string, string>;
/** Each day of the calendar with its marks ("vacaciones", "suspension"…). */
export function readMarks(html: string): Marks {
  const marks: Marks = new Map();
  const parts = html.replace(/<!--[\s\S]*?-->/g, "").split(/class="month-header"[^>]*>/).slice(1);
  for (const part of parts) {
    const title = part.match(/^\s*([a-záéíóú]+)\s+(\d{4})/i);
    const month = title ? MONTHS.indexOf(title[1].toLowerCase()) + 1 : 0;
    if (!title || !month) continue;
    for (const day of part.matchAll(/<span\s+class="day([^"]*)"[^>]*>\s*(\d{1,2})\s*</g))
      marks.set(`${title[2]}-${String(month).padStart(2, "0")}-${day[2].padStart(2, "0")}`, ` ${day[1].trim()} `);
  }
  return marks;
}

/** The school year written on the official page, or null if it is not all there. */
export function readOfficial(html: string, cycle: number): SchoolYear | null {
  const marks = readMarks(html);
  const days = [...marks.keys()].sort();
  const has = (d: string, ...names: string[]) => names.some((n) => (marks.get(d) ?? "").includes(` ${n} `));
  const closed = (d: string) => has(d, "vacaciones", "suspension", "cte-ordinario", "registro-calificaciones");
  const weekend = (d: string) => [0, 6].includes(new Date(d).getUTCDay());
  const start = days.find((d) => has(d, "inicio-clases"));
  const end = days.findLast((d) => has(d, "fin-clases"));
  const holidays = (from: string, to: string) => {
    const list = days.filter((d) => d >= from && d <= to && has(d, "vacaciones"));
    if (!list.length) return null;
    let back = addDays(list[list.length - 1], 1);
    while (marks.has(back) && (weekend(back) || closed(back))) back = addDays(back, 1);
    return { from: list[0], back };
  };
  const winter = holidays(`${cycle}-12-01`, `${cycle + 1}-01-31`);
  const easter = holidays(`${cycle + 1}-02-15`, `${cycle + 1}-05-15`);
  if (!start || !end || !winter || !easter) return null;
  const resting = (d: string) => (d >= winter.from && d < winter.back) || (d >= easter.from && d < easter.back);
  return checkSchoolYear({ cycle, start, end, winter, easter, off: days.filter((d) => d > start && d < end && !weekend(d) && closed(d) && !resting(d)) });
}

/** Reads a page of the SEP. Never follows it anywhere else. */
function page(url: string) {
  return new Promise<string>((resolve, reject) => {
    const request = get(
      url,
      {
        ca: [...rootCertificates, SEP_INTERMEDIATE],
        headers: { "user-agent": "CALA-knowledge/1.0 (+https://www.casaamapa.com)", accept: "text/html" },
        signal: AbortSignal.timeout(8_000),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`HTTP ${response.statusCode}`));
          return;
        }
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > 400_000) request.destroy(new Error("página demasiado grande"));
        });
        response.on("end", () => resolve(text));
        response.on("error", reject);
      },
    );
    request.on("error", reject);
  });
}

type Due = { cycle: number; known: boolean; attempts: number } | null;

/** One search, if one is due. */
export async function searchSeasons(options: { force?: boolean } = {}) {
  const due = await serviceRpc<Due>("pms_service_seasons_due", { force: options.force ?? false });
  if (!due) return { skipped: "nothing_due" };
  const { cycle } = due;
  let data: SchoolYear | null = null;
  let detail = "";
  // The year's own page, or the front page, where the newest one is shown first.
  for (const url of [`${SITE}/${cycle}-${cycle + 1}`, `${SITE}/`]) {
    try {
      const text = await page(url);
      if (!new RegExp(`${cycle}\\s*[-–]\\s*${cycle + 1}`).test(text)) {
        detail ||= "La SEP aún no publica ese ciclo";
        continue;
      }
      data = readOfficial(text, cycle);
      if (data) break;
      detail = "La página de la SEP cambió de formato";
    } catch (error) {
      detail ||= `No se pudo leer la página de la SEP (${error instanceof Error ? error.message.slice(0, 60) : "error"})`;
    }
  }
  await serviceRpc("pms_service_seasons_save", { entry: { cycle, data, source: "sep", detail: data ? null : detail } });
  if (data) cache = null;
  return { cycle, ok: Boolean(data), detail: data ? null : detail, attempts: due.attempts + 1, known: due.known };
}

let cache: { at: number; years: SchoolYear[] } | null = null;
/** The school years known, kept for an hour by each server. */
export async function schoolYears() {
  if (cache && Date.now() - cache.at < 3_600_000) return cache.years;
  const years = await serviceRpc<SchoolYear[]>("pms_service_seasons");
  cache = { at: Date.now(), years: Array.isArray(years) ? years : [] };
  return cache.years;
}
