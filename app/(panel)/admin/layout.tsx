import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import "@fontsource-variable/instrument-sans";
import "@/cala/styles/cala.css";
import "@/cala/styles/device-tiers.css";
import "@/cala/styles/planner.css";
import "@/cala/styles/finance.css";
import "@/cala/styles/loading.css";
import "@/cala/styles/pricing.css";
import "@/cala/styles/account.css";
import "@/cala/styles/support.css";
import "@/cala/styles/amapa.css";
import { SiteAdmin } from "@/cala/site-admin";
import { CalaSplash } from "@/cala/components/ui/cala-loader";
import { calaConfiguration } from "@/lib/cala/config";
export const metadata: Metadata = {
  title: { default: "CALA", template: "%s · CALA" },
  applicationName: "CALA",
  robots: { index: false, follow: false },
  manifest: "/admin/manifest.webmanifest",
  appleWebApp: { capable: true, title: "CALA", statusBarStyle: "default" },
  icons: {
    icon: "/cala/pwa/icon-192.png",
    apple: "/cala/pwa/apple-touch-icon.png",
  },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#603943",
  interactiveWidget: "resizes-content",
};
// Static shell: it holds no data. The panel asks for the workspace when it opens.
export default function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const config = calaConfiguration();
  if (!config.ready)
    return (
      <main className="setup-card">
        <img src="/cala/pwa/icon-192.png" width={72} height={72} alt="CALA" />
        <p className="eyebrow">CALA</p>
        <h1>CALA está instalado</h1>
        <p>
          Falta conectar Supabase para iniciar sesión y cargar los datos del
          alojamiento.
        </p>
        <p>
          Completa la guía <code>docs/SUPABASE_SETUP.md</code> y reinicia el
          servidor.
        </p>
        <details>
          <summary>Configuración pendiente</summary>
          <ul>
            {config.missing.map((key) => (
              <li key={key}>
                <code>{key}</code>
              </li>
            ))}
          </ul>
        </details>
      </main>
    );
  return (
    <Suspense fallback={<CalaSplash />}>
      <SiteAdmin>{children}</SiteAdmin>
    </Suspense>
  );
}
