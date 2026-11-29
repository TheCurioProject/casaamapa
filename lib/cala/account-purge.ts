import { supabaseAdminClient } from "@/cala/infrastructure/supabase/admin";
import { removeOrganizationFiles } from "./guest-mail";
import { serviceRpc } from "./service-rpc";

type Purge = { kind: "user" | "files"; ref: string };

/**
 * What deleting an account leaves outside the database: accounts in Auth and
 * files in Cloudinary. Runs right after the deletion; what fails stays queued
 * and the cron tries again.
 */
export async function runAccountPurges(max = 8) {
  const due = (await serviceRpc<Purge[]>("pms_service_account_purges", { max_items: max })) ?? [];
  let done = 0;
  for (const { kind, ref } of due) {
    try {
      if (kind === "files") await removeOrganizationFiles(ref);
      else {
        const { error } = await supabaseAdminClient().auth.admin.deleteUser(ref);
        if (error && error.status !== 404) throw new Error(error.message);
      }
      await serviceRpc("pms_service_account_purged", { item_kind: kind, item_ref: ref });
      done++;
    } catch (error) {
      console.error("[CALA account] purge pending:", kind, error instanceof Error ? error.message : "");
    }
  }
  return { done, pending: due.length - done };
}
