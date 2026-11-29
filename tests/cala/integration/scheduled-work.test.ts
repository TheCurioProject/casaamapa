import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// Lapsed subscriptions, shared cron batches and platform-wide settings.
let db: PGlite;
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [orgA, orgB, owner, rival, propA, propB] = [1, 2, 3, 4, 5, 6].map(id);
const root = () => db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");
const as = (u: string) => db.exec(`reset role;select set_config('request.jwt.claim.sub','${u}',false);set role authenticated`);
const claim = async (max = 10) =>
  (await db.query<{ r: { id: string; hash: string | null }[] }>("select public.pms_service_calendar_claim($1,300) r", [max])).rows[0].r;
const apply = async (items: unknown[]) =>
  (await db.query<{ r: Record<string, number> }>("select public.pms_service_calendar_apply_batch($1::jsonb) r", [JSON.stringify(items)])).rows[0].r;
const event = (uid: string, arrival: string, departure: string) => ({ uid, arrival, departure, cancelled: false, confirmed: true });

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated;grant execute on function auth.uid(),auth.jwt() to authenticated;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  await db.exec(`
   insert into auth.users(id,email) values('${owner}','Duena@x.mx'),('${rival}','otro@x.mx');
   insert into public.organizations(id,name) values('${orgA}','A'),('${orgB}','B');
   insert into public.organization_members(organization_id,user_id,role_id) select o,u,(select id from public.roles where key='owner' and organization_id is null) from (values('${orgA}'::uuid,'${owner}'::uuid),('${orgB}','${rival}')) v(o,u);
   insert into public.organization_subscriptions(organization_id,plan_key,status,billing_email) values('${orgA}','pro','active','duena@x.mx');`);
  for (const [org, prop, base] of [[orgA, propA, 100], [orgB, propB, 200]] as const)
    await db.exec(`
     insert into public.properties(id,organization_id,name,concept) values('${prop}','${org}','P','hotel');
     insert into public.property_settings(property_id,organization_id) values('${prop}','${org}');
     insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values('${id(base)}','${org}','${prop}','T','unit',2,1000);
     insert into public.units(id,organization_id,property_id,inventory_type_id,name) select ('c0000000-0000-4000-8000-'||lpad((${base}+g)::text,12,'0'))::uuid,'${org}','${prop}','${id(base)}','U'||g from generate_series(1,6) g;
     insert into public.calendar_links(id,organization_id,property_id,unit_id,provider,url,status) select ('c0000000-0000-4000-8000-'||lpad((${base}+50+g)::text,12,'0'))::uuid,'${org}','${prop}',('c0000000-0000-4000-8000-'||lpad((${base}+g)::text,12,'0'))::uuid,'airbnb','https://www.airbnb.mx/calendar/ical/'||g||'.ics','pending' from generate_series(1,6) g;`);
}, 90000);
afterAll(async () => {
  await db?.close();
});

// Casa Amapa is a single installation: no workspace lapses, so every calendar is read.
test("calendars: parallel runs share the work, one failure stops nobody", async () => {
  const first = await claim(8);
  const second = await claim(8);
  expect(first).toHaveLength(8);
  expect(second).toHaveLength(4);
  expect(new Set([...first, ...second].map((x) => x.id)).size).toBe(12);
  expect(await claim(40)).toEqual([]);
  const year = new Date().getUTCFullYear() + 1;
  const result = await apply([
    { id: first[0].id, hash: "h1", events: [event("a", `${year}-02-01`, `${year}-02-04`)] },
    { id: first[1].id, hash: "h2", events: "no es una lista" },
    { id: id(9999), events: [] },
    { id: first[2].id, failure: "El enlace no existe" },
    { id: first[3].id, hash: "h4", events: [] },
  ]);
  expect(result).toEqual({ applied: 2, unchanged: 0, failed: 3 });
  const blocks = (await db.query<{ n: number }>("select count(*)::int n from public.inventory_blocks where organization_id=$1 and status='active'", [orgA])).rows[0].n;
  expect(blocks).toBe(1);
  // Same content: nothing is parsed or rewritten, but its dates stay closed.
  await db.exec("update public.calendar_links set last_sync_at=now()-interval '10 minutes',claimed_at=null");
  const again = await claim(40);
  expect(again.find((x) => x.id === first[0].id)?.hash).toBe("h1");
  expect(again.find((x) => x.id === first[2].id)?.hash).toBeNull(); // failed: read in full next time
  await apply([{ id: first[0].id, unchanged: true }]);
  expect((await db.query<{ n: number }>("select count(*)::int n from public.inventory_blocks where status='active' and organization_id=$1", [orgA])).rows[0].n).toBe(1);
  // Every hour it is applied again even if it did not change.
  await db.exec("update public.calendar_links set last_sync_at=now()-interval '10 minutes',claimed_at=null,applied_at=now()-interval '2 hours'");
  expect((await claim(40)).every((x) => x.hash === null)).toBe(true);
});

test("replies of a guest go to that workspace's owner; accounts are found in one lookup", async () => {
  const q = async (sql: string, v: string) => (await db.query<{ r: string | null }>(sql, [v])).rows[0].r;
  expect(await q("select public.pms_service_guest_mail_reply_to($1) r", propA)).toBe("duena@x.mx");
  expect(await q("select public.pms_service_guest_mail_reply_to($1) r", propB)).toBeNull();
  expect(await q("select public.pms_service_user_by_email($1) r", "DUENA@X.MX")).toBe(owner);
  expect(await q("select public.pms_service_user_by_email($1) r", "nadie@x.mx")).toBeNull();
});

test("customers cannot run server jobs nor touch the platform's mail domain", async () => {
  await as(owner);
  for (const sql of ["select public.pms_service_calendar_claim(1,1)", "select public.pms_service_calendar_apply_batch('[]')", "select public.pms_service_user_by_email('a')", "select public.pms_service_housekeeping()", `select pms_private.subscription_writable('${orgA}')`])
    await expect(db.query(sql), sql).rejects.toThrow(/permission denied/);
  const operator = async (org: string) => (await db.query<{ r: boolean }>("select public.pms_platform_operator($1) r", [org])).rows[0].r;
  expect(await operator(orgA)).toBe(false); // a customer
  expect(await operator(orgB)).toBe(false); // someone else's
  await as(rival);
  expect(await operator(orgB)).toBe(true); // workspace without a plan: the operator's
  await root();
});

test("housekeeping keeps the change log short", async () => {
  await db.exec("update pms_private.workspace_log set at=now()-interval '2 days'");
  await db.query("select public.pms_service_housekeeping()");
  expect((await db.query<{ n: number }>("select count(*)::int n from pms_private.workspace_log")).rows[0].n).toBe(0);
});
