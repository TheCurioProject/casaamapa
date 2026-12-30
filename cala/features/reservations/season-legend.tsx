"use client";
import { useI18n } from "@/cala/lib/i18n";
import { seasonLegend } from "./calendar-shared";

/** "▢ Temporada alta · Navidad y Año Nuevo": only when the dates in view have one. */
export function SeasonLegend({ start, end, country }: { start: string; end: string; country?: string }) {
  const { t } = useI18n();
  const names = seasonLegend(start, end, country, t);
  if (!names) return null;
  return (
    <p className="season-legend">
      <i aria-hidden="true" />
      <span>
        <b>{t("Temporada alta")}</b> · {names}
      </span>
    </p>
  );
}
