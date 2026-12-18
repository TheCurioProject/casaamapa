"use client";
import { useCallback, useState } from "react";
import { uiLocale } from "@/cala/lib/format";
import Link from "@/cala/components/ui/panel-link";
import { useWorkspace } from "@/cala/features/workspace/context";
import { Empty, Icon } from "@/cala/components/ui/primitives";
import {
  guestName,
  ReservationForm,
  ReservationInspector,
} from "@/cala/features/reservations/components";
import { CalendarBlockInfo } from "@/cala/features/reservations/calendar-actions";
import {
  otaCalendarLabel,
  stayDayNote,
} from "@/cala/features/reservations/calendar-shared";
import { dailyStays, importedChannel } from "@/cala/domain/calendar/stays";
import { useI18n } from "@/cala/lib/i18n";
import { money } from "@/cala/lib/format";
import { CustomizeWorkspace } from "@/cala/features/workspace/customize";
import { RecentActivity } from "@/cala/features/workspace/activity";
import { SetupScore } from "@/cala/components/ui/setup-score";
import { workspacePreferences } from "@/cala/domain/workspace/preferences";
import {
  TodayDetailsPanel,
  type TodayKind,
} from "@/cala/features/dashboard/today-details";
export function MobileHome() {
  const { data, can } = useWorkspace();
  const { t } = useI18n();
  const [customize, setCustomize] = useState(false);
  const panels = workspacePreferences(
    data.workspacePreferences?.find(
      (x) =>
        x.userId === data.currentUser.id &&
        x.organizationId === data.currentOrganizationId,
    )?.preferences,
  ).dashboard;
  const [tab, setTab] = useState<"arrival" | "departure" | "inhouse">(
    "arrival",
  );
  const [selected, setSelected] = useState<string | null>(null),
    [create, setCreate] = useState(false);
  const property = data.properties.find((p) => p.id === data.currentPropertyId);
  const [blockId, setBlockId] = useState<string | null>(null);
  const [today, setToday] = useState<TodayKind | null>(null);
  const closeToday = useCallback(() => setToday(null), []);
  // A summary number unfolds today's details and also picks the list below.
  const pick = (
    kind: TodayKind,
    listTab: "arrival" | "departure" | "inhouse",
  ) => {
    setTab(listTab);
    setToday((v) => (v === kind ? null : kind));
  };
  // What the calendar shows: own reservations and the connected channels' stays.
  const daily = dailyStays(data, data.currentPropertyId, data.today);
  const tasks = data.tasks.filter(
    (t) => t.propertyId === data.currentPropertyId && t.status !== "completed",
  );
  const dirty = data.units.filter(
    (u) =>
      u.propertyId === data.currentPropertyId &&
      u.active &&
      u.housekeeping === "dirty",
  );
  const blocked = data.channels.filter(
    (c) => c.propertyId === data.currentPropertyId && c.status === "error",
  );
  const list =
    tab === "arrival"
      ? daily.arriving
      : tab === "departure"
        ? daily.leaving
        : daily.inHouse;
  const note = (arrival: string, departure: string) => {
    const n =
      tab === "arrival"
        ? stayDayNote("arrival", arrival, data.today)
        : stayDayNote("departure", departure, data.today);
    return t(n.key, n.values);
  };
  return (
    <section className="m-home">
      <div className="m-screen-heading">
        <div>
          <p className="eyebrow">TU OPERACIÓN, A LA MANO</p>
          <h1>Hola, {data.currentUser.name.split(" ")[0]}.</h1>
          <p>
            {new Intl.DateTimeFormat(uiLocale(), {
              weekday: "long",
              day: "numeric",
              month: "long",
              timeZone: "UTC",
            }).format(new Date(data.today + "T12:00:00Z"))}
          </p>
        </div>
        {property && (
          <button
            className="m-round-button"
            aria-label="Personalizar Inicio"
            onClick={() => setCustomize(true)}
          >
            <Icon name="settings" />
          </button>
        )}
      </div>
      {!property ? (
        <div className="m-welcome-card">
          <Icon name="property" size={33} />
          <h2>Tu próxima historia empieza aquí</h2>
          <p>
            Configura tu propiedad para empezar a recibir huéspedes y organizar
            cada estancia.
          </p>
          {can("property.write") && (
            <Link className="button primary" href="/admin/onboarding">
              Configurar propiedad
            </Link>
          )}
        </div>
      ) : (
        <>
          {can("reservation.read") && (
            <>
              {panels.metrics && (
                <div className="m-today-summary" aria-label="Resumen de hoy">
                  <button
                    className={today === "arrivals" ? "open" : ""}
                    aria-expanded={today === "arrivals"}
                    onClick={() => pick("arrivals", "arrival")}
                  >
                    <strong>{daily.arrivalsToday.length}</strong>
                    <span>Llegan hoy</span>
                  </button>
                  <button
                    className={today === "departures" ? "open" : ""}
                    aria-expanded={today === "departures"}
                    onClick={() => pick("departures", "departure")}
                  >
                    <strong>{daily.departuresToday.length}</strong>
                    <span>Salen hoy</span>
                  </button>
                  <button
                    className={today === "inhouse" ? "open" : ""}
                    aria-expanded={today === "inhouse"}
                    onClick={() => pick("inhouse", "inhouse")}
                  >
                    <strong>{daily.inHouse.length}</strong>
                    <span>En casa</span>
                  </button>
                </div>
              )}
              {panels.metrics && (
                <TodayDetailsPanel
                  open={today}
                  onClose={closeToday}
                  onSelect={setSelected}
                  onImported={setBlockId}
                />
              )}
              {can("reservation.write") && (
                <button
                  className="button primary m-primary-action"
                  onClick={() => setCreate(true)}
                >
                  <Icon name="plus" />
                  Nueva reserva
                </button>
              )}
              {panels.daily && (
                <>
                  <div className="m-section-title">
                    <h2>Hoy y los próximos 7 días</h2>
                    <Link href="/admin/calendario">
                      Ver calendario <Icon name="chevron-right" size={15} />
                    </Link>
                  </div>
                  <div className="m-segmented" aria-label="Estancias de hoy y los próximos días">
                    {(
                      [
                        ["arrival", "Por llegar"],
                        ["departure", "Por salir"],
                        ["inhouse", "En casa"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        aria-pressed={tab === key}
                        className={tab === key ? "active" : ""}
                        onClick={() => setTab(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="m-stay-list">
                    {list.map(({ id, block, reservation: r, ...stay }) => (
                      <article className="m-stay-card" key={id}>
                        <button
                          className="m-stay-open"
                          onClick={() => (r ? setSelected(id) : setBlockId(id))}
                        >
                          <span className={`m-state-mark ${r?.status ?? "confirmed"}`} />
                          <span>
                            <strong data-no-translate>
                              {r
                                ? guestName(data.guests, r.guestId)
                                : otaCalendarLabel(block)}
                            </strong>
                            <small>
                              {data.units.find((u) => u.id === stay.unitId)
                                ?.name ?? "Pendiente de asignar"}{" "}
                              · {r ? r.source : importedChannel(block!)}
                            </small>
                            <small>
                              {note(stay.arrival, stay.departure)}
                              {r && ` · ${r.confirmationCode}`}
                            </small>
                          </span>
                          <Icon name="chevron-right" size={18} />
                        </button>
                      </article>
                    ))}
                  </div>
                  {!list.length && (
                    <Empty
                      title={
                        tab === "arrival"
                          ? "Sin llegadas en los próximos 7 días"
                          : tab === "departure"
                            ? "Sin salidas en los próximos 7 días"
                            : "Todavía no hay huéspedes en casa"
                      }
                      description="Consulta el calendario para organizar los próximos días."
                    />
                  )}
                </>
              )}
            </>
          )}
          <div className="m-section-title">
            <h2>Necesita atención</h2>
          </div>
          <div className="m-attention-list">
            <Link href="/admin/limpieza">
              <Icon name="housekeeping" />
              <span>
                <strong>{dirty.length} unidades por limpiar</strong>
                <small>Revisa que estén listas para la próxima llegada</small>
              </span>
              <Icon name="chevron-right" size={16} />
            </Link>
            <Link href="/admin/mantenimiento">
              <Icon name="maintenance" />
              <span>
                <strong>{tasks.length} tareas pendientes</strong>
                <small>Limpieza y mantenimiento de esta propiedad</small>
              </span>
              <Icon name="chevron-right" size={16} />
            </Link>
            {can("channel.manage") && blocked.length > 0 && (
              <Link href="/admin/canales">
                <Icon name="channels" />
                <span>
                  <strong>{blocked.length} conexiones con incidencias</strong>
                  <small>
                    Consulta su estado antes de vender disponibilidad
                  </small>
                </span>
                <Icon name="chevron-right" size={16} />
              </Link>
            )}
          </div>
          {panels.metrics && can("finance.read") && (
            <div className="m-finance-summary">
              <span>Cargos de estancias en casa</span>
              <strong>
                {money(
                  data.folioItems
                    .filter((i) =>
                      daily.inHouse.some((s) => s.id === i.reservationId),
                    )
                    .reduce((sum, i) => sum + i.amountMinor, 0),
                  property.currency,
                )}
              </strong>
              <Link href="/admin/finanzas">
                Abrir finanzas <Icon name="chevron-right" size={16} />
              </Link>
            </div>
          )}
          {panels.activity && <RecentActivity />}
          {panels.setup && <SetupScore />}
        </>
      )}
      {blockId && (
        <CalendarBlockInfo id={blockId} onClose={() => setBlockId(null)} />
      )}
      {selected && (
        <ReservationInspector id={selected} onClose={() => setSelected(null)} />
      )}
      {create && <ReservationForm onClose={() => setCreate(false)} />}
      {customize && (
        <CustomizeWorkspace
          section="dashboard"
          onClose={() => setCustomize(false)}
        />
      )}
    </section>
  );
}
