import { z } from "zod";
import { DomainError } from "@/cala/domain/shared/errors";
import { weakPassword } from "./weak-password";

/** Auth (bcrypt) reads up to 72 bytes; more would be refused there. */
export const newPassword = z
  .string()
  .min(8)
  .max(72)
  .refine((v) => new TextEncoder().encode(v).length <= 72);

export function assertPassword(password: string, email = "") {
  if (weakPassword(password, email))
    throw new DomainError(
      "WEAK_PASSWORD",
      "Esa contraseña es fácil de adivinar. Elige otra más larga o menos común.",
      400,
    );
}
