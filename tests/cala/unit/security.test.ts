import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertOrigin } from "@/cala/lib/runtime";
import { body, boundedText } from "@/cala/infrastructure/http/server";
import { isCronAuthorized } from "@/lib/cronAuth";
import { limits, throttle, visitorOf } from "@/lib/cala/throttle";
import { weakPassword } from "@/lib/cala/weak-password";
import { newPassword } from "@/lib/cala/password";
import { pushEndpoint } from "@/lib/cala/web-push";
import { closed, secured } from "@/lib/cala/response-headers";
import { fetchCalendar, providerForUrl } from "@/lib/cala/connectors/ical-feed";
import { htmlToText, isRelayAddress, parseInbound, threadUrlFrom } from "@/lib/cala/connectors/mail-parse";
import { attachmentName } from "@/lib/cala/guest-mail";
import { checkInvite, issueInvite, plainName } from "@/lib/cala/team-invitation";
import { financeCsv, type FinanceOverview } from "@/cala/domain/analytics/finance";

 
const request = (headers: Record<string, string> = {}, text?: BodyInit) =>
  new Request("https://cala.mx/api/x/", { method: "POST", headers: { host: "cala.mx", ...headers }, body: text });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("who is asking", () => {
  it("only this site, whatever shape the origin has", () => {
    expect(() => assertOrigin(request({ origin: "https://cala.mx" }))).not.toThrow();
    for (const headers of [{}, { origin: "null" }, { origin: "x" }, { origin: "https://cala.mx.evil.mx" }, { origin: "https://evil.mx" }])
      expect(() => assertOrigin(request(headers as Record<string, string>))).toThrow(/no procede de este sitio/);
  });
  it("the cron key, exact", () => {
    vi.stubEnv("CRON_SECRET", "clave-larga");
    expect(isCronAuthorized(request({ authorization: "Bearer clave-larga" }))).toBe(true);
    expect(isCronAuthorized(request({ "x-cron-secret": "clave-larga" }))).toBe(true);
    for (const value of ["", "Bearer ", "Bearer clave-larg", "clave-larga"]) expect(isCronAuthorized(request({ authorization: value }))).toBe(false);
    vi.stubEnv("CRON_SECRET", "");
    expect(isCronAuthorized(request({ authorization: "Bearer " }))).toBe(false);
  });
});

describe("limits of attempts", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.test");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  it("429 when the database says so, and no address or IP leaves the server", async () => {
    let sent = "";
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => ((sent = String(init.body)), Response.json(90)));
    await expect(throttle(limits.signin(request({ "cf-connecting-ip": "203.0.113.9" }), "Ana@X.mx"))).rejects.toMatchObject({ status: 429, code: "TOO_MANY_ATTEMPTS" });
    expect(JSON.parse(sent).rules).toHaveLength(3);
    expect(sent).not.toMatch(/ana|203\.0\.113/i);
  });
  it("goes on if the database cannot answer (nobody is left outside)", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ message: "no function" }, { status: 404 }));
    await expect(throttle(limits.password("u1"))).resolves.toBeUndefined();
    vi.stubGlobal("fetch", async () => Response.json(0));
    await expect(throttle(limits.password("u1"))).resolves.toBeUndefined();
  });
  it("one IPv6 subscriber is one visitor; without Cloudflare there is none", () => {
    const of = (ip: string) => visitorOf(request({ "cf-connecting-ip": ip }));
    expect(of("2806:2f0:1::1")).toBe(of("2806:2f0:1:0:ffff:1:2:3"));
    expect(of("2806:2f0:1:1::1")).not.toBe(of("2806:2f0:1:2::1"));
    expect(of("203.0.113.9")).toBe("203.0.113.9");
    expect(visitorOf(request({ "x-forwarded-for": "1.2.3.4" }))).toBeNull();
  });
});

describe("passwords", () => {
  it("refuses what is guessed first and nothing else", () => {
    for (const p of ["12345678", "password123", "Contraseña1", "qwertyui", "aaaaaaaa", "hotel2026!", "calapms1", "87654321"]) expect(weakPassword(p), p).toBe(true);
    expect(weakPassword("anamaria22", "anamaria@x.mx")).toBe(true);
    for (const p of ["nueva-clave-123", "olas y palmeras", "Tr0mpo.Azul", "correcta!9kz"]) expect(weakPassword(p, "ana@x.mx"), p).toBe(false);
  });
  it("fits in what Auth reads", () => {
    expect(newPassword.safeParse("x".repeat(72)).success).toBe(true);
    expect(newPassword.safeParse("x".repeat(73)).success).toBe(false);
    expect(newPassword.safeParse("ñ".repeat(40)).success).toBe(false);
  });
});

describe("what comes in", () => {
  it("stops reading a body that is too long, even without its length", async () => {
    let read = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => (read++, c.enqueue(new Uint8Array(64_000).fill(97))) });
    const long = new Request("https://cala.mx/", { method: "POST", body: endless, duplex: "half" } as RequestInit);
    await expect(boundedText(long, 200_000)).rejects.toMatchObject({ status: 413 });
    expect(read).toBeLessThan(8);
    await expect(body(request({}, "x".repeat(130_000)))).rejects.toMatchObject({ status: 413 });
    expect(await body(request({}, JSON.stringify({ a: "ñandú 🌊" })))).toEqual({ a: "ñandú 🌊" });
  });
  it("a calendar address never points inside", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("must not be called");
    });
    for (const url of ["https://127.0.0.1/a.ics", "https://[::1]/a.ics", "https://[::ffff:127.0.0.1]/a.ics", "https://[::ffff:a9fe:a9fe]/", "https://[fe90::1]/", "https://[64:ff9b::7f00:1]/", "https://169.254.169.254/", "https://2130706433/", "https://localhost./a.ics", "https://db.internal/a.ics", "https://intranet/a.ics", "http://example.com/a.ics", "https://u:p@example.com/a.ics", "https://example.com:8443/a.ics", "https://198.18.0.1/"])
      await expect(fetchCalendar(url), url).rejects.toMatchObject({ code: "INVALID_CALENDAR_URL" });
  });
  it("a domain that only looks like an OTA is not one", () => {
    expect(providerForUrl("https://www.airbnb.com.mx/calendar/x.ics")).toBe("airbnb");
    expect(providerForUrl("https://www.airbnb.co.uk/calendar/x.ics")).toBe("airbnb");
    expect(providerForUrl("https://airbnb.evil.com/x.ics")).toBeNull();
    expect(isRelayAddress("abc@reply.airbnb.com")).toBe(true);
    expect(isRelayAddress("x@m.expediapartnercentral.com")).toBe(true);
    expect(isRelayAddress("x@evilexpediapartnercentral.com")).toBe(false);
    expect(isRelayAddress("x@reply.airbnb.com.evil.mx")).toBe(false);
    expect(threadUrlFrom("airbnb", '<a href="https://airbnb.evil.com/hosting/inbox/1">', "")).toBeNull();
    expect(threadUrlFrom("airbnb", '<a href="https://www.airbnb.mx/hosting/inbox/1?x=1">', "")).toBe("https://www.airbnb.mx/hosting/inbox/1");
    expect(parseInbound({ from: "x <a@airbnb.com.evil.mx>", subject: "Hola", text: "texto", html: null, replyTo: null }).provider).toBeNull();
    expect(parseInbound({ from: "Airbnb <express@airbnb.com>", subject: "Hola", text: "texto", html: null, replyTo: null }).provider).toBe("airbnb");
  });
  it("an e-mail made to hang the reader is read at once", () => {
    const started = Date.now();
    htmlToText("<style ".repeat(60_000));
    htmlToText(" ".repeat(400_000) + "x");
    expect(Date.now() - started).toBeLessThan(1500);
    expect(htmlToText("<style>p{}</style><p>Hola</p><script>alert(1)</script ><p>mundo</p>")).toBe("Hola\nmundo");
  });
});

describe("what goes out", () => {
  it("pushes only reach the browsers' services", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) expect(pushEndpoint(ok), ok).not.toBeNull();
    for (const bad of ["https://example.com/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.mx/", "https://169.254.169.254/", "https://fcm.googleapis.com:8443/", "https://evilapple.com/", "x"]) expect(pushEndpoint(bad), bad).toBeNull();
  });
  it("attachments are named what they are", () => {
    expect(attachmentName("factura.pdf", "application/pdf")).toBe("factura.pdf");
    expect(attachmentName("factura.pdf.exe", "application/pdf")).toBe("factura.pdf.exe.pdf");
    expect(attachmentName("foto.JPEG", "image/jpeg")).toBe("foto.JPEG");
  });
  it("names in CALA's e-mails carry no links", () => {
    expect(plainName("Ana López", "x")).toBe("Ana López");
    expect(plainName("Dra. R. M. de la Cruz", "x")).toBe("Dra. R. M. de la Cruz");
    for (const bad of ["Gana en https://evil.mx", "www.evil.com", "evil.com premio", "a@b.mx", " "]) expect(plainName(bad, "equipo"), bad).toBe("equipo");
  });
  it("spreadsheets get text, not formulas", () => {
    const csv = financeCsv({ buckets: [], channels: [], receivables: [{ code: "C1", guest: "=HYPERLINK(1)", arrival: "", departure: "", totalMinor: -150, paidMinor: 0, balanceMinor: 0 }] } as unknown as FinanceOverview, "MXN");
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).toContain(`"-1.50"`);
  });
  it("every answer is protected, and data is never a page", () => {
    const api = secured(Response.json({}, { status: 401 }), "/api/cala/sync/");
    expect(api.status).toBe(401);
    expect(api.headers.get("x-content-type-options")).toBe("nosniff");
    expect(api.headers.get("content-security-policy")).toContain("default-src 'none'");
    const page = secured(new Response("", { headers: { "Content-Security-Policy": "frame-ancestors *" } }), "/cala/disponibilidad/x/");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors *");
    expect(page.headers.get("cross-origin-resource-policy")).toBeNull();
    expect(["/_next/image/", "/_next/image", "/cdn-cgi/image/x", "/cdn-cgi\\image"].every(closed)).toBe(true);
    expect(["/_next/static/x.js", "/api/cala/sync/", "/"].some(closed)).toBe(false);
  });
});

describe("invitations", () => {
  it("an old link cannot change the password of an account that is already active", async () => {
    const id = "6a7b9f46-d046-4126-99d4-35b4b2314775";
    let user: any = { id, email: "a@b.mx", app_metadata: {} };
    const admin: any = {
      auth: { admin: { getUserById: async () => ({ data: { user }, error: null }), updateUserById: async (_: string, p: any) => ((user = { ...user, ...p }), { data: { user }, error: null }) } },
    };
    const token = new URL(await issueInvite(admin, user, "https://cala.mx")).searchParams.get("invite")!;
    await expect(checkInvite(admin, token)).resolves.toMatchObject({ id });
    user = { ...user, email_confirmed_at: "2026-01-01" };
    await expect(checkInvite(admin, token)).rejects.toMatchObject({ code: "INVITE_INVALID" });
  });
});

it("the session cookie cannot be read by scripts", async () => {
  const set = vi.fn();
  vi.doMock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set }) }));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abcdefgh.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const token = `${part({ alg: "HS256" })}.${part({ exp: Math.floor(Date.now() / 1000) + 3600, sub: "u" })}.c2ln`;
  vi.stubGlobal("fetch", async () => Response.json({ id: "u", aud: "authenticated", email: "a@b.mx", user_metadata: {}, app_metadata: {}, created_at: "2026-01-01" }));
  const { supabaseServerClient } = await import("@/cala/infrastructure/supabase/server");
  await (await supabaseServerClient()).auth.setSession({ access_token: token, refresh_token: "r" });
  const session = set.mock.calls.find(([name]) => /auth-token/.test(name));
  expect(session?.[2]).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
});
