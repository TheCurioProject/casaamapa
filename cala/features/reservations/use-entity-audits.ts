"use client";
import { useEffect, useState } from "react";
import { auditEntry, type AuditRow } from "@/cala/infrastructure/workspace/build";
import { api, useWorkspace } from "@/cala/features/workspace/context";

type Entry = ReturnType<typeof auditEntry>;
/** Last changes of one stay, oldest first: read when it is opened. */
export function useEntityAudits(entityId: string): Entry[] {
  const { data, can } = useWorkspace();
  const organizationId = data.currentOrganizationId;
  const allowed = can("audit.read");
  const [loaded, setLoaded] = useState<{ id: string; entries: Entry[] } | null>(null);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    api<AuditRow[]>(`/api/sync?organizationId=${organizationId}&entity=${entityId}`)
      .then((rows) => active && setLoaded({ id: entityId, entries: rows.map((r) => auditEntry(r, organizationId)) }))
      .catch(() => {
        /* the recent activity already in memory is shown */
      });
    return () => {
      active = false;
    };
  }, [allowed, organizationId, entityId]);
  const entries = new Map<string, Entry>();
  for (const e of loaded?.id === entityId ? loaded.entries : []) entries.set(e.id, e);
  for (const e of data.audits) if (e.entityId === entityId) entries.set(e.id, e);
  return [...entries.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
