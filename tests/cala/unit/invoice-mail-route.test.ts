import { beforeEach, expect, it, vi } from "vitest";

/** /api/cala/invoice-mail: sends the real figures, and never calls a failed read "doesn't exist". */
const property = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const m = vi.hoisted(() => ({ rpc: {} as any, tables: {} as Record<string, any>, sent: [] as any[] }));

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: async (mail: any) => (m.sent.push(mail), { data: { id: "mail-1" }, error: null }) };
  },
}));
vi.mock("@/cala/lib/runtime", () => ({ assertOrigin: () => {} }));
vi.mock("@/lib/cala/throttle", () => ({ limits: { outside: () => [] }, throttle: async () => {} }));
vi.mock("@/lib/cala/connectors/calendar-sync", () => ({ untyped: (client: unknown) => client }));
vi.mock("@/lib/cala/access", () => ({
  assertWritable: () => {},
  requireCalaAccess: async () => ({
    organizationId: "org",
    member: { role_key: "owner" },
    client: {
      rpc: async () => m.rpc,
      from: (table: string) => {
        const answer = m.tables[table] ?? { data: null, error: null };
        const query: any = { then: (done: any, fail: any) => Promise.resolve(answer).then(done, fail) };
        for (const step of ["select", "eq", "not", "limit", "maybeSingle"]) query[step] = () => query;
        return query;
      },
    },
  }),
}));

const { POST } = await import("@/app/api/cala/invoice-mail/route");
const send = () =>
  POST(
    new Request("http://localhost/api/cala/invoice-mail/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId: property, reservationId: id, to: "huesped@correo.com" }),
    }),
  );

beforeEach(() => {
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.sent.length = 0;
  m.rpc = {
    data: [{ id, guest_id: "g", arrival_date: "2027-01-22", departure_date: "2027-01-24", adults: 2, children: 0, total_minor: 400000 }],
    error: null,
  };
  m.tables = {
    guests: { data: { first_name: "Ana", last_name: "López" }, error: null },
    payments: { data: [{ id: "p", amount_minor: 210000, status: "succeeded", concept: "prepayment", method_type: "transfer", provider: "manual", received_at: "2026-12-22" }], error: null },
  };
});

it("sends the total, what was paid and what is left", async () => {
  const response = await send();
  expect(response.status).toBe(200);
  expect(m.sent).toHaveLength(1);
  expect(m.sent[0].to).toEqual(["huesped@correo.com"]);
  for (const text of ["Ana López", "$4,000 MXN", "$2,100 MXN", "$1,900 MXN", "52.5%"]) expect(m.sent[0].html).toContain(text);
});

it("only says the reservation is gone when it is", async () => {
  m.rpc = { data: [], error: null };
  expect((await send()).status).toBe(404);
});

it("a failed read stops the e-mail and is reported as a failure", async () => {
  m.rpc = { data: null, error: { code: "42501" } };
  const refused = await send();
  expect([refused.status, (await refused.json()).code]).toEqual([502, "READ_FAILED"]);
  m.rpc = { data: [{ id, guest_id: "g", arrival_date: "2027-01-22", departure_date: "2027-01-24", adults: 2, children: 0, total_minor: 400000 }], error: null };
  m.tables.payments = { data: null, error: { code: "42501" } };
  expect((await send()).status).toBe(502);
  expect(m.sent).toHaveLength(0);
});
