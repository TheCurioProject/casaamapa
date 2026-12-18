import type { Database, Json } from "@/cala/infrastructure/db/database.types";
import { blockSource } from "@/cala/domain/inventory/block-source";
import type {
  Concept,
  JobStatus,
  Payment,
  Permission,
  RentalMode,
  ReservationStatus,
  Role,
  Snapshot,
} from "@/cala/domain/model";
import { grants } from "@/cala/domain/identity/permissions";
import { today } from "@/cala/domain/shared/dates";
import { workspacePreferences } from "@/cala/domain/workspace/preferences";
import { trashedReservations } from "@/cala/application/queries";

/**
 * Turns the rows of pms_sync into the panel's Snapshot. Pure: it runs in the
 * browser, so reading the workspace costs the server almost nothing.
 */
type Tables = Database["public"]["Tables"];
type Row<N extends keyof Tables> = Tables[N]["Row"];
export type AuditRow = Pick<
  Row<"audit_logs">,
  "id" | "property_id" | "actor_id" | "action" | "entity_id" | "request_id" | "created_at" | "after_json"
>;
export interface SyncRows {
  organizations: Row<"organizations">[];
  properties: Row<"properties">[];
  property_settings: Row<"property_settings">[];
  inventory_types: Row<"inventory_types">[];
  units: Row<"units">[];
  unit_attributes: Row<"unit_attributes">[];
  guests: Omit<Row<"guests">, "organization_id">[];
  /** Each stay with the room it holds. */
  reservations: (Omit<Row<"reservations">, "organization_id" | "total_minor" | "cancelled_at"> &
    Partial<Pick<Row<"reservation_units">, "inventory_type_id" | "unit_id" | "rate_plan_id">>)[];
  reservation_trash: {
    reservation_id: string;
    organization_id: string;
    property_id: string;
    previous_status: string;
    deleted_at: string;
    purge_after: string;
    deleted_by: string | null;
  }[];
  inventory_blocks: Row<"inventory_blocks">[];
  rate_plans: Row<"rate_plans">[];
  /** Grouped: [date, amount, minStay, maxStay, closed|cta|ctd bits, version]. */
  rate_day: {
    property_id: string;
    inventory_type_id: string;
    rate_plan_id: string;
    days: [string, number, number, number, number, number][];
  }[];
  folio_items: (Pick<Row<"folio_items">, "id" | "property_id" | "type" | "description" | "total_minor" | "created_at"> & {
    reservation_id: string;
  })[];
  payments: Row<"payments">[];
  tasks: Row<"tasks">[];
  channel_connections: Row<"channel_connections">[];
  channel_mappings: Row<"channel_mappings">[];
  jobs: Row<"jobs">[];
  audit_logs: AuditRow[];
  automation_rules: Row<"automation_rules">[];
  onboarding_drafts: Row<"onboarding_drafts">[];
  conversations: Row<"conversations">[];
  message_entries: Row<"message_entries">[];
  message_templates: Row<"message_templates">[];
  market_observations: Row<"market_observations">[];
  workspace_preferences: Row<"workspace_preferences">[];
  organization_subscriptions: NonNullable<Snapshot["subscription"]>[];
  team: {
    userId: string;
    name: string;
    email: string | null;
    role: string;
    status: string;
    propertyIds: string[];
    activated?: boolean;
  }[];
}
export interface SyncUser {
  id: string;
  email: string | null;
  metadata: Record<string, unknown>;
}

function primitiveRecord(
  input: Json,
): Record<string, string | number | boolean> {
  if (!input || Array.isArray(input) || typeof input !== "object") return {};
  return Object.fromEntries(
    Object.entries(input).filter(
      (entry): entry is [string, string | number | boolean] =>
        ["string", "number", "boolean"].includes(typeof entry[1]),
    ),
  );
}
function stringRecord(input: Json): Record<string, string> {
  if (!input || Array.isArray(input) || typeof input !== "object") return {};
  return Object.fromEntries(
    Object.entries(input).map(([key, item]) => [key, String(item ?? "")]),
  );
}
function stringArray(input: Json): string[] {
  return Array.isArray(input)
    ? input.filter((item): item is string => typeof item === "string")
    : [];
}
/** Newest entries only: each stay reads its own activity when it is opened. */
export function auditEntry(entry: AuditRow, organizationId: string) {
  return {
    id: entry.id,
    organizationId,
    propertyId: entry.property_id,
    actorId: entry.actor_id ?? "system",
    action: entry.action,
    entityId: entry.entity_id,
    requestId: entry.request_id,
    createdAt: entry.created_at,
    detail: auditDetail(entry.after_json),
  };
}

/** One piece of the snapshot, the tables it is made from and how. */
type Piece = { from: (keyof SyncRows)[]; make: (r: SyncRows, org: string) => unknown };
export const pieces: Partial<Record<keyof Snapshot, Piece>> = {
  workspacePreferences: {
    from: ["workspace_preferences"],
    make: (r) =>
      r.workspace_preferences.map((row) => ({
        id: row.id,
        organizationId: row.organization_id,
        userId: row.user_id,
        version: row.version,
        updatedAt: row.updated_at,
        preferences: workspacePreferences(row.preferences),
      })),
  },
  conversations: {
    from: ["conversations"],
    make: (r) => r.conversations.map((x) => ({
        id: x.id,
        propertyId: x.property_id,
        reservationId: x.reservation_id,
        status: x.status as "open" | "archived",
        assigneeId: x.assignee_id,
        version: x.version,
        updatedAt: x.updated_at,
      })),
  },
  messageEntries: {
    from: ["message_entries"],
    make: (r) => r.message_entries.map((x) => ({
      id: x.id,
      propertyId: x.property_id,
      reservationId: x.reservation_id,
      direction: x.direction as Snapshot["messageEntries"][number]["direction"],
      status: x.status as Snapshot["messageEntries"][number]["status"],
      subject: x.subject,
      body: x.body,
      scheduledAt: x.scheduled_at,
      failureCode: x.failure_code,
      authorId: x.author_id,
      createdAt: x.created_at,
      version: x.version,
    })),
  },
  messageTemplates: {
    from: ["message_templates"],
    make: (r) => r.message_templates.map((x) => ({
        id: x.id,
        propertyId: x.property_id,
        name: x.name,
        locale: x.locale,
        subject: x.subject,
        body: x.body,
        trigger: x.trigger as Snapshot["messageTemplates"][number]["trigger"],
        offsetDays: x.offset_days,
        version: x.version,
        autoSend: Boolean(x.auto_send),
        sendTime: String(x.send_time ?? "10:00").slice(0, 5),
        buttons: Array.isArray(x.buttons)
          ? (x.buttons as { label: string; url: string }[])
          : [],
        documentIds: x.document_ids ?? [],
      })),
  },
  marketObservations: {
    from: ["market_observations"],
    make: (r) => r.market_observations.map((x) => ({
      id: x.id,
      propertyId: x.property_id,
      date: x.stay_date,
      observedOn: x.observed_on,
      source: x.source,
      market: x.market,
      currency: x.currency,
      adrMinor: x.adr_minor,
      occupancyBps: x.occupancy_bps,
      sampleSize: x.sample_size,
    })),
  },
  organizations: {
    from: ["organizations"],
    make: (r) => r.organizations.map((organization) => ({
      id: organization.id,
      name: organization.name,
      currency: organization.default_currency,
      timezone: organization.default_timezone,
    })),
  },
  inventoryTypes: {
    from: ["inventory_types"],
    make: (r) => r.inventory_types.map((item) => ({
      id: item.id,
      propertyId: item.property_id,
      name: item.name,
      sellMode: item.sell_mode as "unit" | "bed",
      maxOccupancy: item.max_occupancy,
      baseRateMinor: item.base_rate_minor,
      amenities: [],
      active: item.active,
    })),
  },
  guests: {
    from: ["guests"],
    make: (r, org) => r.guests.map((guest) => ({
      id: guest.id,
      organizationId: org,
      firstName: guest.first_name,
      lastName: guest.last_name,
      email: guest.email ?? "",
      phone: guest.phone_e164 ?? "",
      country: guest.country_code ?? "",
      notes: guest.notes,
      version: guest.version,
      company: guest.company,
      address: guest.address,
      city: guest.city,
      region: guest.region,
      postalCode: guest.postal_code,
      language: guest.language,
    })),
  },
  blocks: {
    from: ["inventory_blocks"],
    make: (r) => r.inventory_blocks.map((block) => ({
      id: block.id,
      propertyId: block.property_id,
      unitId: block.unit_id,
      arrival: block.start_date,
      departure: block.end_date,
      reason: block.reason,
      otaImport: blockSource(block).external || undefined,
      active: block.status === "active",
    })),
  },
  ratePlans: {
    from: ["rate_plans"],
    make: (r) => r.rate_plans.map((plan) => ({
      id: plan.id,
      propertyId: plan.property_id,
      name: plan.name,
      active: plan.active,
    })),
  },
  payments: {
    from: ["payments"],
    make: (r) => r.payments.map((payment) => ({
      id: payment.id,
      propertyId: payment.property_id,
      reservationId: payment.reservation_id,
      amountMinor: payment.amount_minor,
      provider: payment.provider,
      externalId: payment.provider_payment_id,
      status: payment.status as "pending" | "succeeded" | "failed",
      createdAt: payment.received_at,
      concept: (payment.concept ?? "payment") as Payment["concept"],
      method: payment.method_type,
      note: payment.note ?? "",
    })),
  },
  tasks: {
    from: ["tasks"],
    make: (r) => r.tasks.map((task) => ({
      id: task.id,
      propertyId: task.property_id,
      unitId: task.unit_id,
      kind: task.kind as "housekeeping" | "maintenance",
      title: task.title,
      status: task.status as "pending" | "in_progress" | "completed",
      priority: task.priority as "normal" | "high",
      assigneeId: task.assignee_id,
      version: task.version,
    })),
  },
  jobs: {
    from: ["jobs"],
    make: (r) => r.jobs.map((job) => ({
      id: job.id,
      organizationId: job.organization_id,
      propertyId: job.property_id,
      actorId: job.actor_id,
      type: job.type as Snapshot["jobs"][number]["type"],
      status: job.status as JobStatus,
      step: job.step,
      progress: job.progress,
      message: String(
        primitiveRecord(job.payload).message ?? "Proceso en curso",
      ),
      attempts: job.attempts,
      maxAttempts: job.max_attempts,
      runAfter: job.run_after,
      lockedUntil: job.locked_until,
      lockToken: job.lock_token,
      payload: primitiveRecord(job.payload),
      records: [],
      result: stringArray(job.result),
      lastError: job.last_error_code,
      createdAt: job.created_at,
      updatedAt: job.updated_at,
    })),
  },
  automations: {
    from: ["automation_rules"],
    make: (r) => r.automation_rules.map((automation) => ({
      id: automation.id,
      propertyId: automation.property_id,
      name: automation.name,
      trigger: automation.trigger as Snapshot["automations"][number]["trigger"],
      action: automation.action as Snapshot["automations"][number]["action"],
      enabled: automation.enabled,
      notifyRoles: (automation.notify_roles ?? []) as Role[],
      onlyIfPending: automation.only_if_pending ?? false,
      taskTitle: automation.task_title ?? null,
      taskKind:
        automation.task_kind === "maintenance" ? "maintenance" : "housekeeping",
      assigneeId: automation.assignee_id ?? null,
    })),
  },
  drafts: {
    from: ["onboarding_drafts"],
    make: (r) => r.onboarding_drafts.map((draft) => ({
      id: draft.id,
      organizationId: draft.organization_id,
      userId: draft.user_id,
      step: draft.step,
      data: stringRecord(draft.data),
      updatedAt: draft.updated_at,
    })),
  },
  audits: {
    from: ["audit_logs"],
    make: (r, org) =>
      r.audit_logs
        .map((entry) => auditEntry(entry, org))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
  },
  properties: {
    from: ["properties", "property_settings"],
    make: (r) => {
      const settings = new Map(r.property_settings.map((x) => [x.property_id, x]));
      return r.properties.map((property) => {
        const configuration = settings.get(property.id);
        const onboarding = primitiveRecord(property.onboarding_state);
        return {
          id: property.id,
          organizationId: property.organization_id,
          name: property.name,
          concept: property.concept as Concept,
          city: property.city,
          country: property.country_code,
          timezone: property.timezone,
          currency: property.currency,
          address: property.address,
          checkIn: configuration?.check_in_from?.slice(0, 5) ?? "15:00",
          checkOut: configuration?.check_out_until?.slice(0, 5) ?? "11:00",
          policy: configuration?.policy ?? "",
          taxBps: configuration?.tax_bps ?? 0,
          allowedOverbooking: configuration?.allowed_overbooking ?? 0,
          ...rentalSettings(configuration?.settings_json),
          onboardingComplete: onboarding.complete === true,
          version: property.version,
        };
      });
    },
  },
  units: {
    from: ["units", "unit_attributes"],
    make: (r) => {
      const attributes = new Map<string, Record<string, number>>();
      for (const row of r.unit_attributes) {
        const current = attributes.get(row.unit_id) ?? {};
        if (typeof row.value_json === "number") current[row.key] = row.value_json;
        attributes.set(row.unit_id, current);
      }
      return r.units.map((unit) => ({
      id: unit.id,
      propertyId: unit.property_id,
      inventoryTypeId: unit.inventory_type_id,
      name: unit.name,
      parentUnitId: unit.parent_unit_id,
      active: unit.active,
      housekeeping: unit.housekeeping_status as "clean" | "dirty" | "inspected",
      version: unit.version,
      ...(attributes.has(unit.id)
        ? {
            attributes: {
              bedrooms: attributes.get(unit.id)!.bedrooms ?? 0,
              beds: attributes.get(unit.id)!.beds ?? 0,
              bathrooms: attributes.get(unit.id)!.bathrooms ?? 0,
            },
          }
        : {}),
    }));
    },
  },
  rateDays: {
    from: ["rate_day"],
    make: (r) =>
      r.rate_day.flatMap((g) =>
        g.days.map(([date, amountMinor, minStay, maxStay, flags, version]) => ({
          id: `${g.rate_plan_id}:${g.inventory_type_id}:${date}`,
          propertyId: g.property_id,
          ratePlanId: g.rate_plan_id,
          inventoryTypeId: g.inventory_type_id,
          date,
          amountMinor,
          minStay,
          maxStay,
          closed: (flags & 1) > 0,
          cta: (flags & 2) > 0,
          ctd: (flags & 4) > 0,
          version,
        })),
      ),
  },
  reservations: {
    from: ["reservations", "folio_items"],
    make: (r, org) => {
      const totals = new Map<string, number>();
      for (const item of r.folio_items)
        if (item.type === "room")
          totals.set(item.reservation_id, (totals.get(item.reservation_id) ?? 0) + item.total_minor);
      return r.reservations.map((reservation) => {
        return {
          id: reservation.id,
          organizationId: org,
          propertyId: reservation.property_id,
          guestId: reservation.guest_id,
          inventoryTypeId: reservation.inventory_type_id ?? "",
          unitId: reservation.unit_id ?? null,
          ratePlanId: reservation.rate_plan_id ?? "",
          arrival: reservation.arrival_date,
          departure: reservation.departure_date,
          adults: reservation.adults,
          children: reservation.children,
          status: reservation.status as ReservationStatus,
          source: reservation.source,
          confirmationCode: reservation.confirmation_code,
          currency: reservation.currency,
          totalMinor: totals.get(reservation.id) ?? 0,
          notes: reservation.notes ?? "",
          version: reservation.version,
          createdAt: reservation.booked_at,
        };
      });
    },
  },
  folioItems: {
    from: ["folio_items"],
    make: (r) =>
      r.folio_items.map((item) => ({
        id: item.id,
        propertyId: item.property_id,
        reservationId: item.reservation_id,
        description: item.description,
        amountMinor: item.total_minor,
        kind: item.type === "room" || item.type === "adjustment" ? item.type : "charge",
        createdAt: item.created_at,
      })),
  },
  channels: {
    from: ["channel_connections", "channel_mappings"],
    make: (r) => {
      const mappings = r.channel_mappings;
      return r.channel_connections.map((channel) => ({
      id: channel.id,
      propertyId: channel.property_id,
      name: channel.name,
      provider: channel.provider,
      status: channel.status as "connected" | "disconnected" | "error",
      syncMode: channel.sync_mode as "ari" | "all",
      ownership: channel.field_ownership as "pms" | "channel",
      mappings: mappings
        .filter((mapping) => mapping.connection_id === channel.id)
        .map((mapping) => ({
          inventoryTypeId: mapping.inventory_type_id,
          externalId: mapping.external_id,
          ratePlanId: mapping.rate_plan_id,
        })),
      lastSync: channel.last_sync,
      lastError: channel.last_error_code,
      simulateFailure: false,
      version: channel.version,
    }));
    },
  },
  reservationTrash: {
    from: ["reservation_trash"],
    make: (r) =>
      r.reservation_trash.map((row) => ({
        reservationId: row.reservation_id,
        organizationId: row.organization_id,
        propertyId: row.property_id,
        previousStatus: row.previous_status as ReservationStatus,
        deletedAt: row.deleted_at,
        purgeAfter: row.purge_after,
        deletedBy: row.deleted_by,
      })),
  },
};

export interface SnapshotContext {
  organizationId: string;
  propertyId?: string;
  role: string;
  user: SyncUser;
  writable: boolean;
  notices?: Snapshot["notices"];
}
/** Joins the (memoized) pieces with who is looking and at which property. */
export function assembleSnapshot(
  parts: Partial<Snapshot>,
  rows: SyncRows,
  { organizationId: org, propertyId, role, user, writable, notices }: SnapshotContext,
): Snapshot {
  const properties = parts.properties ?? [];
  const selected = properties.find((p) => p.id === propertyId) ?? properties[0];
  const me = {
    id: user.id,
    name:
      String(user.metadata.name ?? "").trim() ||
      user.email?.split("@")[0] ||
      "Anfitrión",
    email: user.email ?? "",
    assistantCompleted: Boolean(user.metadata.cala_assistant_completed),
  };
  return hideTrashed({
    ...(parts as Snapshot),
    schemaVersion: 2,
    users: [
      ...rows.team
        .filter((member) => member.userId !== user.id)
        .map((member) => ({
          id: member.userId,
          name: member.name,
          email: member.email ?? "",
        })),
      me,
    ],
    memberships: rows.team.map((member) => ({
      id: `${org}:${member.userId}`,
      organizationId: org,
      userId: member.userId,
      role: member.role as Role,
      propertyIds: member.propertyIds,
      status: member.status as "active" | "suspended",
      activated: member.activated,
    })),
    outbox: [],
    // pms_sync answers with whole tables or fails: never a truncated page.
    analyticsComplete: true,
    currentUser: me,
    permissions: (grants[role as Role] ?? grants.viewer) as Permission[],
    currentOrganizationId: org,
    currentPropertyId: selected?.id ?? "",
    development: false,
    today: today(selected?.timezone),
    subscription: rows.organization_subscriptions[0] ?? null,
    notices: notices ?? [],
    writable,
  });
}

/**
 * Stays in the trash leave every list, calendar and total (their charges and
 * payments too) and only show up in the trash, each with its reservation.
 */
function hideTrashed(snapshot: Snapshot): Snapshot {
  const trash = trashedReservations(
    snapshot.reservationTrash ?? [],
    snapshot.reservations,
  );
  if (!trash.length) return { ...snapshot, reservationTrash: [] };
  const ids = new Set(trash.map((t) => t.reservationId));
  return {
    ...snapshot,
    reservationTrash: trash,
    reservations: snapshot.reservations.filter((r) => !ids.has(r.id)),
    folioItems: snapshot.folioItems.filter((x) => !ids.has(x.reservationId)),
    payments: snapshot.payments.filter((x) => !ids.has(x.reservationId)),
  };
}

/** Rental mode and website link kept in property_settings.settings_json. */
function rentalSettings(raw: unknown): {
  rentalMode?: RentalMode;
  websiteLinked?: boolean;
} {
  const json =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mode = json.rentalMode;
  return {
    ...(mode === "whole" || mode === "rooms" || mode === "both"
      ? { rentalMode: mode }
      : {}),
    ...(json.websiteLinked === true ? { websiteLinked: true } : {}),
  };
}

/** Readable audit text: a `message` written by the command, else the raw JSON. */
function auditDetail(value: unknown) {
  if (value === null || value === undefined) return "Operación registrada";
  if (typeof value === "object" && !Array.isArray(value)) {
    const message = (value as Record<string, unknown>).message;
    if (typeof message === "string" && message) return message;
    if (!Object.keys(value).length) return "Operación registrada";
  }
  return JSON.stringify(value);
}
