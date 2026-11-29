import type { Metadata } from "next";
import "./base.css";

export const metadata: Metadata = {
  title: { default: "CALA", template: "%s · CALA" },
  description: "CALA · Sistema de gestión de alojamientos.",
  robots: { index: false, follow: false },
};

// Static on purpose (no headers() or cookies()): the panel's pages are plain
// files. The language is applied in the browser by LocaleProvider.
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es" data-theme="amapa">
      <body className="cala-admin">{children}</body>
    </html>
  );
}
