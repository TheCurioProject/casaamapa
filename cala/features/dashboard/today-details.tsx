"use client";
import { useEffect, useState, type CSSProperties } from "react";
import Link from "@/cala/components/ui/panel-link";
import { Badge, Icon } from "@/cala/components/ui/primitives";
import { addDays, nights } from "@/cala/domain/shared/dates";
import { netPaid } from "@/cala/domain/reservations/payments";
import {
  dailyStays,
  importedChannel,
  type CalendarStay,
} from "@/cala/domain/calendar/stays";
import { otaCalendarLabel } from "@/cala/features/reservations/calendar-shared";
import { guestName } from "@/cala/features/reservations/components";
import { useWorkspace } from "@/cala/features/workspace/context";
import { money, shortDate } from "@/cala/lib/format";
import { useI18n } from "@/cala/lib/i18n";
import { reservationTotal } from "@/cala/features/finance/payments";
import type { Reservation } from "@/cala/domain/model";

/** The three "today" cards on the dashboard that unfold a details panel. */
export type TodayKind = "arrivals" | "departures" | "inhouse";
type IconName = Parameters<typeof Icon>[0]["name"];

const TITLES: Record<TodayKind, string> = {
  arrivals: "Llegadas de hoy",
  departures: "Salidas de hoy",
  inhouse: "En casa",
};
const ICONS: Record<TodayKind, IconName> = {
  arrivals: "arrival",
  departures: "departure",
  inhouse: "bed",
};

/**
 * Inline panel under the dashboard stats, same unfolding as the portfolio
 * cards: who arrives, leaves or is staying today, with quick check-in /
 * check-out, contact links and the stay itself one tap away.
 */
export function TodayDetailsPanel({
  open,
  onClose,
  onSelect,
  onImported,
}: {
  open: TodayKind | null;
  onClose: () => void;
  onSelect: (reservationId: string) => void;
  onImported: (blockId: string) => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <div
      className={"portfolio-details-wrap today-details-wrap" + (open ? " open" : "")}
      aria-hidden={!open}
    >
      <div className="portfolio-details-clip">
        {open && (
          <TodayDetails
            key={open}
            kind={open}
            onClose={onClose}
            onSelect={onSelect}
            onImported={onImported}
          />
        )}
      </div>
    </div>
  );
}

function TodayDetails({
  kind,
  onClose,
  onSelect,
  onImported,
}: {
  kind: TodayKind;
  onClose: () => void;
  onSelect: (reservationId: string) => void;
  onImported: (blockId: string) => void;
}) {
  const { data, can } = useWorkspace();
  const { t } = useI18n();
  const p = data.properties.find((x) => x.id === data.currentPropertyId);
  const today = data.today;
  const tomorrow = addDays(today, 1);
  const daily = dailyStays(data, p?.id ?? "", today);
  const units = data.units.filter((u) => u.propertyId === p?.id && u.active);
  const stays =
    kind === "arrivals"
      ? daily.arrivalsToday
      : kind === "departures"
        ? daily.departuresToday
        : daily.inHouse;
  const people = stays.reduce(
    (a, s) =>
      a + (s.reservation ? s.reservation.adults + s.reservation.children : 0),
    0,
  );
  const unitOf = (s: CalendarStay) => units.find((u) => u.id === s.unitId);
  // Same balance as the reservation's payments card.
  const balanceOf = (r: Reservation) =>
    reservationTotal(data, r) -
    netPaid(data.payments.filter((i) => i.reservationId === r.id));
  const due = stays.reduce(
    (a, s) => a + (s.reservation ? Math.max(0, balanceOf(s.reservation)) : 0),
    0,
  );
  const occupied = new Set(daily.inHouse.map((s) => s.unitId).filter(Boolean));
  const occupancy = units.length
    ? Math.min(100, Math.round((occupied.size / units.length) * 100))
    : 0;
  const status = (s: CalendarStay) => s.reservation?.status;

  const kpis: {
    label: string;
    value: string | number;
    icon: IconName;
    meter?: number;
  }[] =
    kind === "arrivals"
      ? [
          { label: t("Llegadas de hoy"), value: stays.length, icon: "arrival" },
          { label: t("Huéspedes"), value: people, icon: "guests" },
          {
            label: t("Ya en casa"),
            value: stays.filter((s) => status(s) === "checked_in").length,
            icon: "check-in",
          },
          {
            label: t("Unidades por preparar"),
            value: stays.filter((s) => unitOf(s)?.housekeeping === "dirty")
              .length,
            icon: "housekeeping",
          },
        ]
      : kind === "departures"
        ? [
            {
              label: t("Salidas de hoy"),
              value: stays.length,
              icon: "departure",
            },
            {
              label: t("Ya salieron"),
              value: stays.filter((s) => status(s) === "checked_out").length,
              icon: "check-out",
            },
            {
              label: t("Por salir"),
              value: stays.filter((s) => status(s) !== "checked_out").length,
              icon: "door",
            },
            can("finance.read") && p
              ? { label: t("Saldo por cobrar"), value: money(due, p.currency), icon: "payment" }
              : { label: t("Huéspedes"), value: people, icon: "guests" },
          ]
        : [
            { label: t("Estancias en casa"), value: stays.length, icon: "bed" },
            { label: t("Huéspedes"), value: people, icon: "guests" },
            {
              label: t("Ocupación hoy"),
              value: occupancy + "%",
              icon: "occupancy",
              meter: occupancy,
            },
            {
              label: t("Salen mañana"),
              value: stays.filter((s) => s.departure === tomorrow).length,
              icon: "departure",
            },
          ];

  // Second column: what comes next, or which units are free tonight.
  const next =
    kind === "arrivals"
      ? daily.arriving.filter((s) => s.arrival > today)
      : kind === "departures"
        ? daily.leaving.filter((s) => s.departure > today)
        : [];
  const free = units.filter((u) => !occupied.has(u.id));
  const stayName = (s: CalendarStay) =>
    s.reservation
      ? guestName(data.guests, s.reservation.guestId)
      : (otaCalendarLabel(s.block) ?? importedChannel(s.block!));

  return (
    <section
      className={"property-details today-details today-" + kind}
      id={"today-details-" + kind}
      aria-label={t(TITLES[kind])}
    >
      <header className="property-details-head">
        <span className="property-details-mark" aria-hidden="true">
          <Icon name={ICONS[kind]} size={26} />
        </span>
        <div className="property-details-title">
          <p className="eyebrow">
            {t("HOY")} · {shortDate(today).toUpperCase()}
            {p ? " · " + p.name : ""}
          </p>
          <h3>{t(TITLES[kind])}</h3>
          <p className="muted">
            {stays.length
              ? t(stays.length === 1 ? "{count} estancia" : "{count} estancias", {
                  count: stays.length,
                })
              : kind === "arrivals"
                ? t("Nadie llega hoy.")
                : kind === "departures"
                  ? t("Nadie sale hoy.")
                  : t("No hay huéspedes en casa hoy.")}
          </p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={t("Cerrar detalles")}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="property-details-kpis today-details-kpis">
        {kpis.map((k, i) => (
          <div
            className="property-kpi"
            key={k.label}
            style={{ "--i": i } as CSSProperties}
          >
            <span className="property-kpi-label">
              <Icon name={k.icon} size={15} />
              {k.label}
            </span>
            <strong>{k.value}</strong>
            {k.meter !== undefined && (
              <span className="property-kpi-meter" aria-hidden="true">
                <span style={{ width: k.meter + "%" }} />
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="property-details-body today-details-body">
        <div className="today-stays">
          <p className="eyebrow">
            {kind === "inhouse" ? t("HUÉSPEDES EN CASA") : t("HOY")}
          </p>
          {can("reservation.read") ? (
            stays.length ? (
              <ul>
                {stays.map((s, i) => (
                  <TodayStayRow
                    key={s.id}
                    stay={s}
                    kind={kind}
                    index={i}
                    name={stayName(s)}
                    balance={s.reservation ? balanceOf(s.reservation) : 0}
                    onOpen={() =>
                      s.reservation ? onSelect(s.reservation.id) : onImported(s.id)
                    }
                  />
                ))}
              </ul>
            ) : (
              <p className="muted">{t("Todo listo por aquí")}</p>
            )
          ) : (
            <p className="muted">
              {t("Consulta tus tareas de limpieza y mantenimiento.")}
            </p>
          )}
        </div>
        <div className="property-upcoming">
          {kind === "inhouse" ? (
            <>
              <p className="eyebrow">{t("LIBRES ESTA NOCHE")}</p>
              {free.length ? (
                <ul>
                  {free.slice(0, 6).map((u) => (
                    <li key={u.id}>
                      <span className="property-upcoming-date">
                        <Icon name="door" size={14} />
                      </span>
                      <span className="property-upcoming-name">{u.name}</span>
                      <small>
                        <Badge status={u.housekeeping} />
                      </small>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t("Todas las unidades están ocupadas.")}</p>
              )}
            </>
          ) : (
            <>
              <p className="eyebrow">
                {kind === "arrivals"
                  ? t("PRÓXIMAS LLEGADAS")
                  : t("PRÓXIMAS SALIDAS")}
              </p>
              {next.length && can("reservation.read") ? (
                <ul>
                  {next.slice(0, 5).map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        className="today-upcoming-button"
                        onClick={() =>
                          s.reservation
                            ? onSelect(s.reservation.id)
                            : onImported(s.id)
                        }
                      >
                        <span className="property-upcoming-date">
                          {shortDate(kind === "arrivals" ? s.arrival : s.departure)}
                        </span>
                        <span className="property-upcoming-name" data-no-translate>
                          {stayName(s)}
                        </span>
                        <small>{unitOf(s)?.name ?? t("Sin asignar")}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  {t("Nada más en los próximos 7 días.")}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <footer className="property-details-actions">
        {kind === "arrivals" && can("reservation.write") && (
          <Link href="/admin/reservas" className="button secondary">
            <Icon name="reservation" />
            {t("Reservas")}
          </Link>
        )}
        <Link href="/admin/calendario" className="button secondary">
          <Icon name="calendar" />
          {t("Calendario")}
        </Link>
        <Link href="/admin/limpieza" className="button secondary">
          <Icon name="housekeeping" />
          {t("Limpieza")}
        </Link>
        {kind === "departures" && can("finance.read") && (
          <Link href="/admin/finanzas" className="button secondary">
            <Icon name="finance" />
            {t("Finanzas")}
          </Link>
        )}
      </footer>
    </section>
  );
}

/** One stay: opens its card; quick check-in/out and contact on the side. */
function TodayStayRow({
  stay,
  kind,
  index,
  name,
  balance,
  onOpen,
}: {
  stay: CalendarStay;
  kind: TodayKind;
  index: number;
  name: string;
  balance: number;
  onOpen: () => void;
}) {
  const { data, can, command, notify } = useWorkspace();
  const { t } = useI18n();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const r = stay.reservation;
  const unit = data.units.find((u) => u.id === stay.unitId);
  const guest = r ? data.guests.find((g) => g.id === r.guestId) : undefined;
  const n = nights(stay.arrival, stay.departure).length;
  const digits = (guest?.phone ?? "").replace(/\D/g, "");
  // Which step fits today: check in who arrives, check out who leaves.
  const action: "checked_in" | "checked_out" | null =
    !r || !can("reservation.write")
      ? null
      : r.status === "confirmed" && r.arrival <= data.today && kind !== "departures"
        ? "checked_in"
        : r.status === "checked_in" && r.departure <= data.today
          ? "checked_out"
          : null;
  const actionLabel =
    action === "checked_in" ? t("Check-in") : t("Check-out");
  const run = async () => {
    if (!r || !action || busy) return;
    setBusy(true);
    try {
      await command({
        type: "reservation.transition",
        id: r.id,
        status: action,
        version: r.version,
      });
      notify(
        action === "checked_in"
          ? t("Check-in registrado")
          : t("Check-out registrado"),
      );
      setConfirm(false);
    } catch (e) {
      notify(e instanceof Error ? e.message : t("No se pudo guardar."), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="today-stay" style={{ "--i": index } as CSSProperties}>
      <button type="button" className="today-stay-main" onClick={onOpen}>
        <span className="avatar soft" aria-hidden="true">
          {name
            .split(" ")
            .map((w) => w[0])
            .slice(0, 2)
            .join("")}
        </span>
        <span className="today-stay-text">
          <strong data-no-translate>{name}</strong>
          <small>
            {unit?.name ?? t("Sin asignar")}
            {kind === "arrivals" && unit && (
              <>
                {" · "}
                <span className={"today-unit-state " + unit.housekeeping}>
                  {t(
                    unit.housekeeping === "dirty"
                      ? "Por limpiar"
                      : unit.housekeeping === "inspected"
                        ? "Inspeccionada"
                        : "Limpia",
                  )}
                </span>
              </>
            )}
            {" · "}
            {kind === "inhouse"
              ? t("Sale {date}", { date: shortDate(stay.departure) })
              : t(n === 1 ? "{n} noche" : "{n} noches", { n })}
            {r && (
              <>
                {" · "}
                {t("{count} huéspedes", { count: r.adults + r.children })}
              </>
            )}
          </small>
        </span>
        <span className="today-stay-status">
          {r ? (
            <Badge status={r.status} />
          ) : (
            <span className="badge" data-no-translate>
              {importedChannel(stay.block!)}
            </span>
          )}
          {r && can("finance.read") && balance > 0 && (
            <small className="today-stay-due">
              {t("Debe {amount}", { amount: money(balance, r.currency) })}
            </small>
          )}
        </span>
      </button>
      <span className="today-stay-actions">
        {digits.length >= 8 && (
          <>
            <a
              className="icon-button"
              href={"https://wa.me/" + digits}
              target="_blank"
              rel="noreferrer"
              aria-label={t("WhatsApp")}
              title={t("WhatsApp")}
            >
              <Icon name="whatsapp-generic" size={16} />
            </a>
            <a
              className="icon-button"
              href={"tel:+" + digits}
              aria-label={t("Llamar")}
              title={t("Llamar")}
            >
              <Icon name="phone" size={16} />
            </a>
          </>
        )}
        {action &&
          (confirm ? (
            <>
              <button
                type="button"
                className="button primary small"
                disabled={busy}
                onClick={() => void run()}
              >
                {busy ? t("Guardando…") : t("Confirmar {action}", { action: actionLabel })}
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t("Volver")}
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                <Icon name="close" size={16} />
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button secondary small"
              onClick={() => setConfirm(true)}
            >
              <Icon name={action === "checked_in" ? "check-in" : "check-out"} size={16} />
              {actionLabel}
            </button>
          ))}
      </span>
    </li>
  );
}
