import { beforeEach, describe, expect, it, vi } from "vitest";

/** /api/cala/account: what it refuses, and the order in which it deletes. */
 
const m = vi.hoisted(() => ({
  log: [] as string[],
  password: "correcta",
  auth: { email: "ana@x.mx", password: "correcta" },
  rpc: {} as Record<string, any>,
  stripeFails: false,
  staff: false,
  existing: null as any,
  sent: [] as string[],
}));
const org = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: async ({ password }: any) =>
        password === m.auth.password ? { error: null } : { error: { status: 400, code: "invalid_credentials", message: "x" } },
      signOut: async () => ({ error: null }),
    },
  }),
}));
vi.mock("@/lib/cala/access", () => ({
  ORGANIZATION_COOKIE: "cala-org",
  requireCalaAccess: async () => ({
    user: { id: "u1", email: m.auth.email, user_metadata: {} },
    client: {
      auth: {
        updateUser: async ({ data }: any) => (m.log.push("profile:" + data.name), { error: null }),
        refreshSession: async () => (m.log.push("refresh"), {}),
        signInWithPassword: async () => (m.log.push("signin"), { error: null }),
        signOut: async (o?: any) => (m.log.push("signout" + (o?.scope ? ":" + o.scope : "")), { error: null }),
      },
    },
  }),
}));
vi.mock("@/cala/infrastructure/supabase/admin", () => ({
  supabaseAdminClient: () => ({
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { id: "u1", email: m.auth.email, user_metadata: { name: "Ana López Ruiz" } } }, error: null }),
        updateUserById: async (_: string, p: any) => (m.log.push("update:" + Object.keys(p)), { error: null }),
        deleteUser: async (id: string) => (m.log.push("deleteUser:" + id), { error: null }),
      },
    },
    from: () => ({ select: () => ({ eq: async () => ({ count: 0, error: null }) }) }),
  }),
}));
vi.mock("@/lib/cala/users", () => ({ findUserByEmail: async () => m.existing }));
vi.mock("@/lib/cala/service-rpc", () => ({
  serviceRpc: async (name: string, args: any) => {
    m.log.push(name.replace("pms_service_", ""));
    const answer = m.rpc[name];
    if (answer instanceof Error) throw answer;
    return typeof answer === "function" ? answer(args) : answer;
  },
}));
vi.mock("@/lib/cala/throttle", () => ({ limits: { password: () => [] }, throttle: async () => {} }));
vi.mock("@/lib/cala/guest-mail", () => ({ removeOrganizationFiles: async (id: string) => void m.log.push("files:" + id) }));
vi.mock("@/lib/cala/account-mail", () => ({
  sendEmailChangeCode: async (to: string) => void m.sent.push("code:" + to),
  sendEmailChanged: async (to: string) => void m.sent.push("changed:" + to),
  sendPasswordChanged: async (to: string) => void m.sent.push("password:" + to),
  alertTeam: async (subject: string, intro: string) => void m.sent.push("team:" + intro),
  sendAccountDeleted: async (to: string, _: string, eraseAt: string | null) => void m.sent.push("deleted:" + to + (eraseAt ? ":" + eraseAt.slice(0, 10) : "")),
}));
import { GET, POST } from "@/app/api/cala/account/route";

const call = async (body: unknown, origin = "https://cala.test") => {
  const response = await POST(
    new Request("https://cala.test/api/cala/account/", {
      method: "POST",
      headers: { origin, host: "cala.test", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, json: (await response.json()) as any, cookie: response.headers.get("set-cookie") };
};

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "k");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "p");
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(m, { log: [], sent: [], stripeFails: false, staff: false, existing: null });
  m.auth = { email: "ana@x.mx", password: "correcta" };
  m.rpc = {
    pms_service_account_overview: {
      pendingEmail: null,
      workspaces: [
        { id: org, name: "Mía", role: "owner", closes: true, customer: "cus_1", subscription: "sub_1" },
        { id: other, name: "Ajena", role: "viewer", closes: false, customer: "cus_2", subscription: "sub_2" },
      ],
    },
    pms_service_email_change_start: "ok",
    pms_service_email_change_check: { status: "ok", email: "nueva@x.mx" },
    pms_service_account_changed: ["cus_1"],
    pms_service_account_delete: { closed: 1, eraseAt: "2026-12-02T06:00:00Z" },
    pms_service_account_purges: [{ kind: "files", ref: org }, { kind: "user", ref: "u1" }],
  };
});

describe("account API", () => {
  it("shows the account without Stripe ids, and splits an old single name", async () => {
    const json = (await (await GET()).json()) as any;
    expect(json).toMatchObject({ email: "ana@x.mx", firstName: "Ana", lastName: "López Ruiz" });
    expect(JSON.stringify(json)).not.toMatch(/cus_|sub_/);
  });

  it("refuses other sites", async () => {
    expect((await call({ action: "email_cancel" }, "https://malo.test")).status).toBe(403);
  });

  it("cleans the name and renews the session that carries it", async () => {
    const r = await call({ action: "profile", firstName: "  Ana\u0000 <b>María ", lastName: " de  la Luz" });
    expect(r.json).toMatchObject({ firstName: "Ana b María", lastName: "de la Luz" });
    expect(m.log).toEqual(["profile:Ana b María de la Luz", "refresh", "account_changed"]);
    expect((await call({ action: "profile", firstName: "  ", lastName: "X" })).status).toBe(400);
  });

  it("e-mail: needs the password, refuses a taken address, and only a code makes the change", async () => {
    const start = (email: string, current = "correcta") => call({ action: "email_start", email, current });
    expect((await start("nueva@x.mx", "mala")).json.code).toBe("WRONG_PASSWORD");
    expect((await start("ANA@x.mx")).json.code).toBe("SAME_EMAIL");
    m.existing = { id: "u9", email_confirmed_at: "ayer" };
    expect((await start("nueva@x.mx")).json.code).toBe("EMAIL_TAKEN");
    m.existing = null;
    expect(m.sent).toEqual([]);
    expect((await start("Nueva@x.mx")).json.pendingEmail).toBe("nueva@x.mx");
    expect(m.sent).toEqual(["code:nueva@x.mx"]);
    expect(m.log.filter((l) => l.startsWith("update"))).toEqual([]);

    m.rpc.pms_service_email_change_check = { status: "invalid" };
    expect((await call({ action: "email_finish", code: "123456" })).json.code).toBe("CODE_INVALID");
    m.rpc.pms_service_email_change_check = { status: "ok", email: "nueva@x.mx" };
    m.log.length = 0;
    expect((await call({ action: "email_finish", code: "123456" })).json.email).toBe("nueva@x.mx");
    expect(m.log).toEqual(["email_change_check", "update:email,email_confirm", "account_changed", "refresh"]);
    // The old address is told.
    expect(m.sent).toContain("changed:ana@x.mx");
  });

  it("password: needs the current one, must change, and closes the other sessions", async () => {
    expect((await call({ action: "password", current: "mala", password: "otra-larga" })).json.code).toBe("WRONG_PASSWORD");
    expect((await call({ action: "password", current: "correcta", password: "correcta" })).json.code).toBe("SAME_PASSWORD");
    expect((await call({ action: "password", current: "correcta", password: "corta" })).status).toBe(400);
    expect(m.log).toEqual([]);
    expect((await call({ action: "password", current: "correcta", password: "otra-larga" })).json).toEqual({ ok: true, signedIn: true });
    expect(m.log).toEqual(["update:password", "signin", "signout:others"]);
    expect(m.sent).toEqual(["password:ana@x.mx"]);
  });

  it("delete: wrong password or another list delete nothing", async () => {
    m.rpc.pms_service_account_overview.workspaces = [{ id: other, name: "Ajena", role: "viewer", closes: false }];
    expect((await call({ action: "delete", current: "mala", closing: [], reason: "price" })).json.code).toBe("WRONG_PASSWORD");
    expect((await call({ action: "delete", current: "correcta", closing: [org], reason: "price" })).json.code).toBe("ACCOUNT_CHANGED");
    expect((await call({ action: "delete", current: "correcta", closing: [] })).status).toBe(400);
    expect(m.log).not.toContain("account_delete");
    expect(m.sent).toEqual([]);
  });

  it("delete: the owner of Casa Amapa cannot erase the installation", async () => {
    const r = await call({ action: "delete", current: "correcta", closing: [org], reason: "price" });
    expect(r.json.code).toBe("OWNER_ACCOUNT");
    expect(m.log).not.toContain("account_delete");
    expect(m.log).not.toContain("signout");
  });

  it("delete: a team member leaves, then the session, files and account go", async () => {
    m.rpc.pms_service_account_overview.workspaces = [{ id: other, name: "Ajena", role: "viewer", closes: false }];
    m.rpc.pms_service_account_delete = { closed: 0, eraseAt: null };
    m.rpc.pms_service_account_purges = [{ kind: "user", ref: "u1" }];
    const r = await call({ action: "delete", current: "correcta", closing: [], reason: "other" });
    expect(r.status).toBe(200);
    expect(m.log).toEqual(["account_overview", "account_delete", "signout", "account_purges", "deleteUser:u1", "account_purged"]);
    expect(m.sent).toEqual(["deleted:ana@x.mx"]);
    expect(r.cookie).toMatch(/cala-org=;/);
  });

  it("delete: a failure in the database is said, and nobody is signed out", async () => {
    m.rpc.pms_service_account_overview.workspaces = [{ id: other, name: "Ajena", role: "viewer", closes: false }];
    m.rpc.pms_service_account_delete = new Error("pms_service_account_delete: timeout");
    const r = await call({ action: "delete", current: "correcta", closing: [], reason: "price" });
    expect(r.json).toMatchObject({ code: "ACCOUNT_UNAVAILABLE" });
    expect(JSON.stringify(r.json)).not.toContain("pms_service");
    expect(m.log).not.toContain("signout");
  });
});
