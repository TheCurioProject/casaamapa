import type { ConnectorProvider } from "@/cala/features/integrations/connectors";
import { otaGuides } from "@/cala/features/integrations/connectors";

/** Where the host reads their e-mail: decides which instructions they see. */
export type MailApp = "gmail" | "outlook" | "yahoo" | "icloud" | "other";
export const mailApps: [MailApp, string, string][] = [
  ["gmail", "Gmail", "También correos de empresa en Google"],
  ["outlook", "Outlook", "Hotmail, Live o Microsoft 365"],
  ["yahoo", "Yahoo", "Yahoo, Ymail"],
  ["icloud", "iCloud", "iCloud, Me, Mac"],
  ["other", "Otro", "El de tu dominio u otra empresa"],
];

const domainOf = (email: string) => email.trim().toLowerCase().split("@")[1] ?? "";

/** null: a domain of their own, only they know where they open it. */
export function mailAppFor(email: string): MailApp | null {
  const domain = domainOf(email);
  // TELUS e-mail runs on Google Workspace: same settings screens as Gmail.
  if (/^(gmail|googlemail)\.com$/.test(domain) || /^(telus|telusplanet)\.net$/.test(domain)) return "gmail";
  if (isPersonalMicrosoft(email)) return "outlook";
  if (/^(yahoo|ymail|rocketmail)\.[a-z.]+$/.test(domain)) return "yahoo";
  if (/^(icloud|me|mac)\.com$/.test(domain)) return "icloud";
  return null;
}

/** Microsoft closed password access for other apps on these accounts (2024): CALA cannot send from them. */
export const isPersonalMicrosoft = (email: string) => /^(outlook|hotmail|live|msn)\.[a-z.]+$/.test(domainOf(email));

export const noticeDomains = (otas: ConnectorProvider[]) => otas.flatMap((o) => otaGuides[o].mailDomains);
export const gmailFilter = (domains: string[]) => `from:(${domains.join(" OR ")})`;

/** Opens the account they typed, also with several Google accounts signed in. */
const gmail = (email: string, place: string) => `https://mail.google.com/mail/?authuser=${encodeURIComponent(email.trim())}#${place}`;
export const gmailForwardingUrl = (email: string) => gmail(email, "settings/fwdandpop");
export const gmailSearchUrl = (email: string, filter: string) => gmail(email, `search/${encodeURIComponent(filter)}`);
export const outlookRulesUrl = (email: string) =>
  isPersonalMicrosoft(email) ? "https://outlook.live.com/mail/0/options/mail/rules" : "https://outlook.office.com/mail/options/mail/rules";
