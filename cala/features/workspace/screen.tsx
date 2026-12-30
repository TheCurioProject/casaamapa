"use client";
import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import { Skeleton } from "@/cala/components/ui/primitives";

/** Each section downloads its own code the first time it is opened. */
function lazy<P extends object>(load: () => Promise<ComponentType<P>>) {
  return dynamic<P>(() => load().then((m) => ({ default: m })), { ssr: false, loading: () => <Skeleton /> });
}
const Guests = lazy(() => import("@/cala/features/guests/screen").then((m) => m.Guests));
const Inbox = lazy(() => import("@/cala/features/messaging/screen").then((m) => m.Inbox));
const Templates = lazy(() => import("@/cala/features/messaging/templates").then((m) => m.Templates));
const Market = lazy(() => import("@/cala/features/operations/market").then((m) => m.Market));
const Dashboard = lazy(() => import("@/cala/features/dashboard/screen").then((m) => m.Dashboard));
const Reservations = lazy(() => import("@/cala/features/reservations/screen").then((m) => m.Reservations));
const Calendar = lazy(() => import("@/cala/features/reservations/calendar").then((m) => m.Calendar));
const Inventory = lazy(() => import("@/cala/features/inventory/screen").then((m) => m.Inventory));
const Rates = lazy(() => import("@/cala/features/inventory/rates").then((m) => m.Rates));
const Onboarding = lazy(() => import("@/cala/features/onboarding/screen").then((m) => m.Onboarding));
const Pricing = lazy(() => import("@/cala/features/pricing/screen").then((m) => m.Pricing));
const Channels = lazy(() => import("@/cala/features/integrations/channels").then((m) => m.Channels));
const Jobs = lazy(() => import("@/cala/features/integrations/jobs").then((m) => m.Jobs));
const Operations = lazy(() => import("@/cala/features/operations/screen").then((m) => m.Operations));
const Finance = lazy(() => import("@/cala/features/finance/screen").then((m) => m.Finance));
const Automations = lazy(() => import("@/cala/features/operations/automation").then((m) => m.Automations));
const Settings = lazy(() => import("@/cala/features/settings/screen").then((m) => m.Settings));
const Team = lazy(() => import("@/cala/features/settings/screen").then((m) => m.Team));
const Account = lazy(() => import("@/cala/features/account/screen").then((m) => m.Account));
export function WorkspaceScreen({ section }: { section: string }) {
  switch (section) {
    case "huespedes":
      return <Guests />;
    case "inbox":
      return <Inbox />;
    case "plantillas":
      return <Templates />;
    case "mercado":
      return <Market />;
    case "inicio":
      return <Dashboard />;
    case "reservas":
      return <Reservations />;
    case "calendario":
      return <Calendar />;
    case "inventario":
      return <Inventory />;
    case "tarifas":
      return <Rates />;
    case "precios":
      return <Pricing />;
    case "onboarding":
      return <Onboarding />;
    case "canales":
      return <Channels />;
    case "actividad":
      return <Jobs />;
    case "limpieza":
      return <Operations kind="housekeeping" />;
    case "mantenimiento":
      return <Operations kind="maintenance" />;
    case "finanzas":
      return <Finance />;
    case "automatizaciones":
      return <Automations />;
    case "equipo":
      return <Team />;
    case "ajustes":
      return <Settings />;
    case "cuenta":
      return <Account />;
    default:
      return <Dashboard />;
  }
}
