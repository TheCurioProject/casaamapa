/**
 * Subscription catalogue shared by the landing page, sign-up and billing.
 * Prices and limits MUST match public.plans (its price_minor is the total with
 * IVA, migration 20261212000000_plan_price_pro; limits and features, migration
 * 20261213000000_plan_units_features): the database enforces limits and
 * features, and the payment processors charge the total.
 */
export type PlanKey = "esencial" | "pro";

/** Features that not every plan includes (public.plans.features). */
export type PlanFeature = "market" | "guest_mail_auto";

export type Plan = {
  key: PlanKey;
  name: string;
  /** Monthly price before tax. What the customer pays is priceWithIva(plan). */
  priceMxn: number;
  maxProperties: number;
  /** Units across every property of the workspace. */
  maxUnits: number;
  /** Units in one property (equal to maxUnits when only the total matters). */
  maxUnitsPerProperty: number;
  /** Pro-only features this plan includes. */
  includes: PlanFeature[];
  tagline: string;
  highlight?: string;
  /** Why today's price is special; shown wherever the price is. */
  promo?: string;
  features: string[];
};

export const PLANS: Plan[] = [
  {
    key: "esencial",
    name: "Esencial",
    priceMxn: 810,
    maxProperties: 2,
    maxUnits: 20,
    maxUnitsPerProperty: 20,
    includes: [],
    tagline: "Para casas, villas y hoteles boutique que quieren dejar las libretas y el Excel.",
    highlight: "Recomendado",
    features: [
      "Hasta 2 propiedades y 20 unidades en total",
      "Calendario, reservas y huéspedes",
      "Sincronización iCal con Airbnb, Booking y más",
      "Inbox de mensajes de OTAs",
      "Housekeeping y mantenimiento",
      "Finanzas y reportes",
      "Tarifas y automatizaciones",
      "Equipo ilimitado con roles y permisos",
      "App instalable en celular con notificaciones",
    ],
  },
  {
    key: "pro",
    name: "Pro",
    priceMxn: 1620,
    maxProperties: 5,
    maxUnits: 80,
    maxUnitsPerProperty: 40,
    includes: ["market", "guest_mail_auto"],
    tagline: "Para operadores con varias propiedades y un equipo que necesita orden.",
    features: [
      "Hasta 5 propiedades y 80 unidades en total, con máximo 40 en una sola propiedad",
      "Por ejemplo, dos hoteles de 40 o cinco alojamientos de 16",
      "Todas las funciones de Esencial",
      "Correos automáticos al huésped",
      "Estudio de mercado",
      "Soporte prioritario por correo",
    ],
  },
];

/** For operations beyond any limit of Pro: priced on request, not sold online. */
export const GROUPS = {
  name: "Grupos",
  price: "A la medida",
  tagline: "Operaciones que superen cualquiera de los límites de Pro, con configuración y soporte según su tamaño.",
  features: [
    "Más de 5 propiedades, más de 80 unidades o más de 40 en una propiedad",
    "Todas las funciones de Pro",
    "Configuración y soporte según su tamaño",
  ],
  quote: "Cotización",
};

/** Opens an e-mail to CALA asking for a Grupos quote. */
export function groupsQuoteHref(locale: "es" | "en" = "es") {
  const subject = locale === "en" ? "Quote for the Grupos plan" : "Cotización del plan Grupos";
  const body =
    locale === "en"
      ? "Hi, I would like a quote for CALA Grupos.\n\nNumber of properties:\nUnits in total:\nLargest property (units):\nCity:\n"
      : "Hola, quiero una cotización de CALA Grupos.\n\nNúmero de propiedades:\nUnidades en total:\nPropiedad más grande (unidades):\nCiudad:\n";
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Whether a plan includes a feature. No plan (unmanaged workspace): everything. */
export function planIncludes(planKey: string | null | undefined, feature: PlanFeature) {
  if (!planKey) return true;
  return PLANS.find((p) => p.key === planKey)?.includes.includes(feature) ?? true;
}

/** Cheapest plan with the feature, to tell people where it is. */
export function planWith(feature: PlanFeature) {
  return PLANS.find((p) => p.includes.includes(feature))!;
}

export const SUPPORT_EMAIL = "admin.calapms@gmail.com";

/** Free trial length for new workspaces (0 disables it). */
export function trialDays(env: NodeJS.ProcessEnv = process.env) {
  const value = Number(env.CALA_TRIAL_DAYS ?? 14);
  return Number.isFinite(value) && value >= 0 && value <= 60 ? Math.floor(value) : 14;
}

export function planByKey(key: string | null | undefined): Plan | undefined {
  return PLANS.find((p) => p.key === key);
}

/** Mexican value-added tax, charged on top of the plan price. */
export const IVA_RATE = 0.16;

/** Rounded in cents, so subtotal + IVA is always exactly the total. */
export function ivaOf(plan: Pick<Plan, "priceMxn">) {
  return Math.round(plan.priceMxn * 100 * IVA_RATE) / 100;
}

/** What the customer pays every month, and what must be charged. */
export function priceWithIva(plan: Pick<Plan, "priceMxn">) {
  return Math.round(plan.priceMxn * 100 + ivaOf(plan) * 100) / 100;
}

/** Always with cents: with IVA the totals are not whole pesos. */
export function formatMxn(amount: number) {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}
