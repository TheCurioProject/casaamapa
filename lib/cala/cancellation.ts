/** Why someone leaves: the same list in the form, the database and the team's panel. */
export const CANCEL_REASONS = [
  "price",
  "missing_feature",
  "hard_to_use",
  "bugs",
  "support",
  "switched",
  "closed_business",
  "not_needed",
  "other",
  "undisclosed",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

const labels: Record<CancelReason, string> = {
  price: "Es muy caro para mí",
  missing_feature: "Le falta algo que necesito",
  hard_to_use: "Me resultó difícil de usar",
  bugs: "Tuve fallas o errores",
  support: "No quedé conforme con el soporte",
  switched: "Me cambié a otro sistema",
  closed_business: "Cerré o vendí mi alojamiento",
  not_needed: "Ya no lo necesito por ahora",
  other: "Otro motivo",
  undisclosed: "Prefiero no decirlo",
};
export const reasonLabel = (reason: string | null | undefined) => labels[reason as CancelReason] ?? "Sin respuesta";

/** Stripe's own question, when they cancel in its portal. */
export function reasonFromStripe(feedback: string | null | undefined): CancelReason | null {
  const map: Record<string, CancelReason> = {
    too_expensive: "price",
    missing_features: "missing_feature",
    switched_service: "switched",
    unused: "not_needed",
    customer_service: "support",
    too_complex: "hard_to_use",
    low_quality: "bugs",
    other: "other",
  };
  return map[feedback ?? ""] ?? null;
}
