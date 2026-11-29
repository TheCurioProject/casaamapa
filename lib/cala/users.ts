import type { SupabaseClient } from "@supabase/supabase-js";
import { invariant } from "@/cala/domain/shared/errors";
import type { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";

type Admin = ReturnType<typeof supabaseAdminClient>;

/** The Supabase Auth user with that address, or null. */
export async function findUserByEmail(admin: Admin, email: string) {
  const { data: id, error } = await (admin as unknown as SupabaseClient).rpc(
    "pms_service_user_by_email",
    { address: email },
  );
  invariant(!error, "ACCOUNT_UNAVAILABLE", "No se pudo verificar la cuenta. Intenta de nuevo.", 503);
  if (!id) return null;
  const { data } = await admin.auth.admin.getUserById(String(id));
  return data?.user ?? null;
}
