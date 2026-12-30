import { catalog } from "@/cala/lib/i18n-catalog";
import { catalog2 } from "@/cala/lib/i18n-catalog-2";
import { catalog3 } from "@/cala/lib/i18n-catalog-3";
import { catalog4 } from "@/cala/lib/i18n-catalog-4";
import { catalog5 } from "@/cala/lib/i18n-catalog-5";
import { catalog6 } from "@/cala/lib/i18n-catalog-6";
import { catalog7 } from "@/cala/lib/i18n-catalog-7";
import { catalog8 } from "@/cala/lib/i18n-catalog-8";
import { catalog9 } from "@/cala/lib/i18n-catalog-9";
import { catalog10 } from "@/cala/lib/i18n-catalog-10";
import { catalog11 } from "@/cala/lib/i18n-catalog-11";
import { catalog13 } from "@/cala/lib/i18n-catalog-13";
import { advisorEnglish } from "@/cala/domain/analytics/advisor";

export const englishCatalog: Record<string, string> = {
  ...catalog,
  ...catalog2,
  ...catalog3,
  ...catalog4,
  ...catalog5,
  ...catalog6,
  ...catalog7,
  ...catalog8,
  ...catalog9,
  ...catalog10,
  ...catalog11,
  ...catalog13,
  ...advisorEnglish,
};
