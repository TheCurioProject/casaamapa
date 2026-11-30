import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  gmailFilter,
  gmailForwardingUrl,
  gmailSearchUrl,
  isPersonalMicrosoft,
  mailAppFor,
  noticeDomains,
  outlookRulesUrl,
} from "@/cala/features/messaging/mail-apps";
import { parseInbound } from "@/lib/cala/connectors/mail-parse";

const r = vi.hoisted(() => ({
  domains: { list: vi.fn(), get: vi.fn() },
  webhooks: { list: vi.fn(), create: vi.fn(), remove: vi.fn() },
  rpc: vi.fn(),
}));
vi.mock("resend", () => ({
  Resend: class {
    domains = r.domains;
    webhooks = r.webhooks;
  },
}));
vi.mock("@/cala/infrastructure/supabase/admin", () => ({ supabaseAdminClient: () => ({ rpc: r.rpc }) }));
import { configureMail, reception } from "@/lib/cala/connectors/mail";

describe("the assistant speaks to hosts", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : /\.tsx?$/.test(n) ? [join(dir, n)] : []));

  test("no host screen or text names the mail provider or the server's settings", () => {
    // reception-setup.tsx is the owner's one-time Resend setup (Casa Amapa has no CALA team panel).
    const screens = files("cala/features").filter((f) => !f.includes("/platform/") && !f.endsWith("reception-setup.tsx"));
    const catalogs = readdirSync("cala/lib").filter((f) => f.startsWith("i18n-catalog")).map((f) => join("cala/lib", f));
    for (const f of [...screens, ...catalogs, "app/api/cala/connectors/route.ts", "app/api/cala/guest-mail/route.ts"])
      expect(readFileSync(f, "utf8"), f).not.toMatch(/RESEND_|CALA_INBOUND|resend\.(com|app)|Resend (→|conectado|sin conectar|no pudo)|Conecta Resend|Vercel →/);
  });

  test("only owners and admins can see or change where CALA receives mail", () => {
    const route = readFileSync("app/api/cala/connectors/route.ts", "utf8");
    for (const action of ["mail.reception", "mail.connect"])
      expect(route).toMatch(new RegExp(`case "${action.replace(".", "\\.")}": \\{\\s*mailAdmin\\(access\\.member\\.role_key\\);`));
    expect(route).toMatch(/roleKey === "owner" \|\| roleKey === "admin"/);
    // Resend does not follow the 308 this site sends for a trailing slash.
    expect(route).toMatch(/\/api\/cala\/inbound-email`/);
    expect(route.match(/configureMail\(/g)?.length).toBe(1);
  });

  test("their e-mail decides the instructions", () => {
    expect(["a@gmail.com", "a@telus.net", "a@hotmail.com", "a@outlook.com.mx", "a@yahoo.com.mx", "a@icloud.com", "a@hotelbrisa.mx", "a@nogmail.com"].map(mailAppFor)).toEqual(
      ["gmail", "gmail", "outlook", "outlook", "yahoo", "icloud", null, null],
    );
    expect(isPersonalMicrosoft("a@live.com")).toBe(true);
    expect(isPersonalMicrosoft("a@hotelbrisa.mx")).toBe(false);
    expect(outlookRulesUrl("a@hotmail.com")).toContain("outlook.live.com");
    expect(outlookRulesUrl("a@hotelbrisa.mx")).toContain("outlook.office.com");
  });

  test("Gmail opens the right account and only the chosen platforms are forwarded", () => {
    const domains = noticeDomains(["airbnb", "vrbo"]);
    expect(domains).toEqual(["airbnb.com", "vrbo.com", "homeaway.com"]);
    expect(gmailFilter(domains)).toBe("from:(airbnb.com OR vrbo.com OR homeaway.com)");
    expect(gmailForwardingUrl("ana+1@gmail.com")).toBe("https://mail.google.com/mail/?authuser=ana%2B1%40gmail.com#settings/fwdandpop");
    expect(decodeURIComponent(gmailSearchUrl("a@gmail.com", gmailFilter(domains)))).toContain("#search/from:(airbnb.com OR vrbo.com OR homeaway.com)");
  });

  test("other mailboxes' confirmations only show links to their own site", () => {
    const mail = (link: string) =>
      parseInbound({ from: "Yahoo <no-reply@cc.yahoo.com>", replyTo: null, subject: "Verify your forwarding address", text: `Code: 481516\n${link}`, html: null });
    expect(JSON.parse(mail("https://login.yahoo.com/verify?x=1").summary)).toEqual({ code: "481516", link: "https://login.yahoo.com/verify?x=1" });
    expect(JSON.parse(mail("https://yahoo.com.evil.mx/verify").summary).link).toBe("");
    expect(parseInbound({ from: "x <a@yahoo.com.evil.mx>", replyTo: null, subject: "Verify forwarding", text: "Code: 4815", html: null }).kind).toBe("other");
    expect(parseInbound({ from: "Expedia <x@m.expediamail.com>", replyTo: null, subject: "Hola", text: "texto", html: null }).provider).toBe("expedia");
  });
});

describe("the owner chooses the receiving domain", () => {
  const endpoint = "https://calapms.com/api/cala/inbound-email/";
  const domain = (receiving: string, mx: string) => {
    r.domains.list.mockResolvedValue({ data: { data: [{ id: "d1", name: "inbox.calapms.com", status: "verified", capabilities: { sending: "enabled", receiving } }] } });
    r.domains.get.mockResolvedValue({ data: { status: "verified", records: [{ record: "Receiving", status: mx }] } });
  };
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("CALA_INBOUND_DOMAIN", "");
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    r.webhooks.list.mockResolvedValue({ data: { data: [{ id: "w0", endpoint, status: "enabled" }, { id: "w1", endpoint: "https://otro.mx/", status: "enabled" }] } });
    r.webhooks.create.mockResolvedValue({ data: { id: "w2", signing_secret: "whsec_x" } });
    r.rpc.mockResolvedValue({ data: {}, error: null });
  });

  test("a domain that cannot receive yet is never offered to customers", async () => {
    domain("disabled", "pending");
    await expect(configureMail("inbox.calapms.com", endpoint)).rejects.toThrow(/recepción activada/);
    domain("enabled", "pending");
    await expect(configureMail("inbox.calapms.com", endpoint)).rejects.toThrow(/registro MX/);
    await expect(configureMail("x@abcd.resend.app", endpoint)).rejects.toThrow(/dominio tuyo/);
    await expect(configureMail("inbox.calapms.com", "http://localhost:3000/")).rejects.toThrow(/https/);
    expect(r.webhooks.remove).not.toHaveBeenCalled();
    expect(r.webhooks.create).not.toHaveBeenCalled();
  });

  test("connecting replaces only CALA's own webhook and saves it", async () => {
    domain("enabled", "verified");
    expect(await configureMail("inbox.calapms.com", endpoint)).toEqual({ domain: "inbox.calapms.com" });
    expect(r.webhooks.remove.mock.calls).toEqual([["w0"]]);
    expect(r.rpc).toHaveBeenCalledWith("pms_service_mail_settings_save", { new_domain: "inbox.calapms.com", new_webhook: "w2", new_secret: "whsec_x" });
  });

  test("the panel says what is missing and never shows a secret", async () => {
    domain("enabled", "verified");
    r.rpc.mockResolvedValue({ data: { domain: "inbox.calapms.com", webhookId: "w0", webhookSecret: "whsec_secret" } });
    const state = await reception(endpoint);
    expect(state).toEqual({ apiKey: true, ready: true, domain: "inbox.calapms.com", domains: [{ name: "inbox.calapms.com", receiving: true, verified: true }], webhook: true, error: null });
    expect(JSON.stringify(state)).not.toContain("whsec");
    r.domains.list.mockResolvedValue({ data: null, error: { message: "restricted_api_key: only send" } });
    expect((await reception(endpoint)).error).toMatch(/Full access/);
  });
});
