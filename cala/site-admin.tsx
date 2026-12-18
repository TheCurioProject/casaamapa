"use client";
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { watchFields } from "@/cala/lib/field-formatter";
import { watchStaleChunks } from "@/cala/lib/fresh-chunks";
import { LocaleProvider, type Locale } from "@/cala/lib/i18n";
import { PwaProvider } from "@/cala/features/pwa/provider";
import { WorkspaceApp } from "@/cala/features/workspace/app";
import { CalaLoadingLayer } from "@/cala/components/ui/loading-layer";
export function SiteAdmin({ locale }: { children?: React.ReactNode; locale?: Locale }) {
  useEffect(() => watchStaleChunks(), []);
  useEffect(() => watchFields(), []);
  const section = usePathname().split("/")[2] || "inicio";
  return (
    <LocaleProvider initialLocale={locale}>
      <PwaProvider>
        <CalaLoadingLayer />
        <WorkspaceApp section={section === "login" ? "inicio" : section} />
      </PwaProvider>
    </LocaleProvider>
  );
}
