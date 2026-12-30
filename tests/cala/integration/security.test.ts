import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// What the database must never allow, checked on the final schema with the same
// default grants Supabase has (there, whatever is created is open to everyone
// unless the migration closes it).
let db: PGlite;
 
const u = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = u(1), manager = u(2), helper = u(3), staff = u(4), stranger = u(5), wide = u(6);
const org = u(11), rival = u(12), north = u(21), south = u(22), foreign = u(23);
const rows = async <T = any>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args as any[])).rows;
const list = async (sql: string) => (await rows<Record<string, unknown>>(sql)).map((r) => String(Object.values(r)[0]));
async function as<T>(user: string | null, work: () => Promise<T>, session?: string) {
  await db.exec(
    `reset role;select set_config('request.jwt.claim.sub','${user ?? ""}',false),set_config('request.jwt.claims','${session ? JSON.stringify({ session_id: session }) : "{}"}',false);set role ${user ? "authenticated" : "anon"};`,
  );
  try {
    return await work();
  } finally {
    await db.exec("reset role;select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','{}',false);");
  }
}
let key = 0;
const command = (user: string, value: object) =>
  as(user, () => rows("select public.pms_command($1::jsonb,$2) r", [JSON.stringify({ organizationId: org, ...value }), `security-${++key}`]));

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;
     alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
     alter default privileges in schema public grant all on functions to anon,authenticated,service_role;
     alter default privileges in schema public grant all on sequences to anon,authenticated,service_role;
     grant usage on schema public to anon,authenticated,service_role;
     create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create table auth.sessions(id uuid primary key,user_id uuid);
     create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
     create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
     grant usage on schema auth to authenticated,anon;grant execute on function auth.uid(),auth.jwt() to authenticated,anon;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  for (const [id, name] of [[owner, "owner"], [manager, "manager"], [helper, "helper"], [staff, "staff"], [stranger, "stranger"], [wide, "wide"]])
    await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${name}@x.mx`]);
  const role = (k: string) => `(select id from public.roles where key='${k}' and organization_id is null)`;
  await db.exec(`
   insert into public.organizations(id,name) values('${org}','Mía'),('${rival}','Ajena');
   insert into public.properties(id,organization_id,name,concept) values('${north}','${org}','Norte','hotel'),('${south}','${org}','Sur','hotel'),('${foreign}','${rival}','Otra','hotel');
   insert into public.organization_members(organization_id,user_id,role_id,all_properties) values
    ('${org}','${owner}',${role("owner")},true),('${org}','${manager}',${role("manager")},false),('${org}','${helper}',${role("housekeeping")},false),('${org}','${wide}',${role("viewer")},true);
   insert into public.member_property_scopes(organization_id,user_id,property_id) values('${org}','${manager}','${north}'),('${org}','${helper}','${south}');
   insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values('${u(31)}','${org}','${north}','T','unit',2,1000),('${u(32)}','${rival}','${foreign}','T','unit',2,1000);
   insert into public.units(id,organization_id,property_id,inventory_type_id,name) values('${u(41)}','${org}','${north}','${u(31)}','Mía 1'),('${u(42)}','${rival}','${foreign}','${u(32)}','Ajena 1');
   insert into pms_private.platform_staff(user_id,role) values('${staff}','owner');
   insert into auth.sessions values('${u(91)}','${owner}');
  `);
}, 120000);
afterAll(async () => {
  await db?.close();
});

test("every table has row security and nobody outside the server can write one", async () => {
  expect(await list(`select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind in ('r','p') and n.nspname in ('public','pms_private','site') and not c.relrowsecurity`)).toEqual([]);
  expect(await list(`select table_schema||'.'||table_name||':'||grantee||':'||privilege_type from information_schema.role_table_grants
    where table_schema in ('public','pms_private','site') and (grantee in ('anon','PUBLIC') or grantee='authenticated' and privilege_type<>'SELECT')`)).toEqual([]);
  expect(await list(`select table_name from information_schema.role_table_grants where grantee='authenticated' and table_schema in ('pms_private','site')`)).toEqual([]);
  // A table people read has a rule about which rows.
  expect(await list(`select g.table_name from information_schema.role_table_grants g where g.grantee='authenticated' and g.table_schema='public'
    and not exists(select 1 from pg_policies p where p.schemaname='public' and p.tablename=g.table_name)`)).toEqual([]);
  // Views would read with their owner's eyes.
  expect(await list(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('v','m') and n.nspname in ('public','pms_private','site')`)).toEqual([]);
});

test("the mail routes only select columns a signed-in person may read", async () => {
  const selects = ["invoice-mail", "guest-mail"].flatMap((route) =>
    [...readFileSync(`app/api/cala/${route}/route.ts`, "utf8").matchAll(/\.from\("(\w+)"\)\s*\.select\("([^"]+)"/g)].flatMap(([, table, columns]) =>
      columns.replace(/\w+\([^)]*\)/g, "").split(",").map((column) => column.trim()).filter((column) => /^\w+$/.test(column)).map((column) => [table, column]),
    ),
  );
  expect(selects.length).toBeGreaterThan(10);
  const refused: string[] = [];
  for (const [table, column] of selects) {
    const [{ ok }] = await rows<{ ok: boolean }>("select has_column_privilege('authenticated',$1::text,$2::text,'select') ok", [`public.${table}`, column]);
    if (!ok) refused.push(`${table}.${column}`);
  }
  expect(refused).toEqual([]);
});

test("the functions each role can call are exactly these", async () => {
  const callable = (role: string, schemas: string) =>
    list(`select n.nspname||'.'||p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname in (${schemas}) and has_function_privilege('${role}',p.oid,'execute') and has_schema_privilege('${role}',n.oid,'usage') order by 1`);
  expect(await callable("anon", "'public','pms_private','site'")).toEqual(["public.pms_public_calendar"]);
  expect(await callable("authenticated", "'public','pms_private','site'")).toEqual([
    "pms_private.can_access",
    "pms_private.can_guest",
    "public.platform_coupons",
    "public.platform_me",
    "public.platform_read",
    "public.platform_write",
    "public.pms_billing_overview",
    "public.pms_calendar_closed_dates",
    "public.pms_calendar_sync_check",
    "public.pms_command",
    "public.pms_connector",
    "public.pms_context",
    "public.pms_entity_audits",
    "public.pms_guest_mail",
    "public.pms_mail_sender",
    "public.pms_notifications",
    "public.pms_platform_operator",
    "public.pms_pricing",
    "public.pms_public_calendar",
    "public.pms_rates_batch",
    "public.pms_reservations",
    "public.pms_support",
    "public.pms_sync",
    "public.pms_team",
  ]);
  // Functions that run with more rights never look names up where others could put theirs.
  expect(await list(`select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','pms_private','site') and p.prosecdef and not coalesce(p.proconfig,'{}') && array['search_path=""','search_path=']`)).toEqual([]);
});

test("a new function or table is born closed", async () => {
  await db.exec("create function public.later() returns int language sql as 'select 1';create table public.later_table(id int);");
  expect(await list("select has_table_privilege('authenticated','public.later_table','select')::text union all select has_table_privilege('anon','public.later_table','select')::text")).toEqual(["false", "false"]);
  expect(await list("select has_function_privilege('authenticated','public.later()','execute')::text union all select has_function_privilege('anon','public.later()','execute')::text")).toEqual(["false", "false"]);
  await db.exec("begin;set local cala.allow='bulk';drop function public.later();drop table public.later_table;commit;");
});

test("a closed session reads and does nothing, even with a token that has not expired", async () => {
  const look = () => list("select name from public.properties order by 1");
  expect(await as(owner, look, u(91))).toEqual(["Norte", "Sur"]);
  expect(await as(owner, look, u(92))).toEqual([]);
  for (const call of [`public.pms_connector('{"type":"state","organizationId":"${org}","propertyId":"${north}"}')`, `public.pms_notifications('{"action":"list","organizationId":"${org}"}')`, `public.pms_reservations('${org}','${north}')`, `public.pms_billing_overview('${org}')`])
    await expect(as(owner, () => rows(`select ${call}`), u(92)), call).rejects.toThrow(/FORBIDDEN/);
});

test("another customer's unit is refused without looking at their calendar", async () => {
  await expect(command(owner, { type: "block.create", propertyId: north, unitId: u(42), arrival: "2027-01-01", departure: "2027-01-03", reason: "x" })).rejects.toThrow(/INVALID_UNIT/);
  await expect(command(owner, { type: "block.create", propertyId: foreign, unitId: u(42), arrival: "2027-01-01", departure: "2027-01-03", reason: "x" })).rejects.toThrow(/FORBIDDEN/);
  await command(owner, { type: "block.create", propertyId: north, unitId: u(41), arrival: "2027-01-01", departure: "2027-01-03", reason: "x" });
  expect(await as(stranger, () => list("select id from public.inventory_blocks"))).toEqual([]);
});

test("inner functions are not a way around pms_command", async () => {
  for (const fn of ["pms_save_reservation", "pms_move_reservation", "pms_transition_reservation", "pms_block_unit", "pms_command_before_trash"])
    await expect(as(owner, () => rows(`select public.${fn}('{}','12345678')`)), fn).rejects.toThrow(/permission denied/);
});

test("who manages some properties only gives and takes access to those", async () => {
  const invite = (propertyIds: string[]) => command(manager, { type: "team.invite", name: "X", email: "stranger@x.mx", role: "viewer", propertyIds });
  await expect(invite([])).rejects.toThrow(/SCOPE_ESCALATION/);
  await expect(invite([south])).rejects.toThrow(/SCOPE_ESCALATION/);
  await expect(invite([north, south])).rejects.toThrow(/SCOPE_ESCALATION/);
  // Nothing new for somebody who already had every property.
  await command(manager, { type: "team.update", id: wide, role: "viewer", status: "active", propertyIds: [] });
  await expect(command(manager, { type: "team.remove", id: helper })).rejects.toThrow(/SCOPE_ESCALATION/);
  await expect(command(manager, { type: "team.update", id: helper, role: "viewer", status: "active", propertyIds: [north] })).rejects.toThrow(/SCOPE_ESCALATION/);
  await invite([north]);
  await expect(command(manager, { type: "team.update", id: stranger, role: "viewer", status: "active", propertyIds: [] })).rejects.toThrow(/SCOPE_ESCALATION/);
  await expect(command(manager, { type: "team.update", id: stranger, role: "viewer", status: "active", propertyIds: [north, south] })).rejects.toThrow(/SCOPE_ESCALATION/);
  await command(manager, { type: "team.remove", id: stranger });
  // The owner is not limited.
  await command(owner, { type: "team.update", id: helper, role: "housekeeping", status: "active", propertyIds: [] });
  await command(owner, { type: "team.update", id: helper, role: "housekeeping", status: "active", propertyIds: [south] });
});

test("a customer who adds and removes CALA's staff does not delete their account", async () => {
  const removable = async (id: string) => (await rows("select public.pms_service_account_removable($1) r", [id]))[0].r;
  await command(owner, { type: "team.invite", name: "S", email: "staff@x.mx", role: "viewer", propertyIds: [] });
  expect(await removable(staff)).toBe(false);
  await command(owner, { type: "team.remove", id: staff });
  expect(await removable(staff)).toBe(false);
  expect(await removable(stranger)).toBe(true);
  expect(await removable(owner)).toBe(false);
});

test("leaving a workspace takes its notifications and devices along", async () => {
  await db.exec(`insert into public.notifications(organization_id,user_id,kind,title,dedupe_key) values('${org}','${wide}','test','Huésped Pérez llega hoy','n1')`);
  const bell = (value: object) => as(wide, () => rows("select public.pms_notifications($1::jsonb) r", [JSON.stringify({ organizationId: org, ...value })]));
  for (let i = 0; i < 12; i++) await bell({ action: "subscribe", endpoint: `https://fcm.googleapis.com/${i}`, p256dh: "B".repeat(40), auth: "a".repeat(16) });
  expect((await bell({ action: "list" }))[0].r.devices).toBe(10);
  expect(await as(wide, () => list("select title from public.notifications"))).toHaveLength(1);
  for (let i = 0; i < 14; i++) await bell({ action: "test" });
  expect(await list(`select count(*) from public.notifications where user_id='${wide}' and kind='test'`)).toEqual(["10"]);
  await command(owner, { type: "team.remove", id: wide });
  expect(await list(`select title from public.notifications where user_id='${wide}' union all select endpoint from public.push_subscriptions where user_id='${wide}'`)).toEqual([]);
});

test("limits count in one step, open again by themselves and forget", async () => {
  const hit = async (k: string, max: number, seconds = 60) => Number((await rows("select public.pms_service_throttle($1::jsonb) r", [JSON.stringify([{ key: k.padEnd(20, "x"), max, seconds }])]))[0].r);
  expect([await hit("a", 2), await hit("a", 2), (await hit("a", 2)) > 0, await hit("b", 2)]).toEqual([0, 0, true, 0]);
  await db.exec("update pms_private.throttle set until=now()-interval '2 hours'");
  expect(await hit("a", 2)).toBe(0);
  await db.exec("select public.pms_service_housekeeping()");
  expect(await list("select count(*) from pms_private.throttle")).toEqual(["1"]);
  await expect(as(owner, () => rows("select public.pms_service_throttle('[]')"))).rejects.toThrow(/permission denied/);
});

test("guest e-mail: a customer's day has a ceiling and the rest are unaffected", async () => {
  const allowed = async (o: string) => (await list(`select pms_private.guest_mail_allowed('${o}')::text`))[0];
  await db.exec(`insert into public.organization_subscriptions(organization_id,plan_key,status,trial_ends_at) values('${org}','esencial','trialing',now()+interval '3 days')`);
  expect([await allowed(org), await allowed(rival)]).toEqual(["true", "true"]);
  await db.exec(`insert into public.guests(id,organization_id,first_name,last_name,email) values('${u(51)}','${org}','A','B','a@b.mx');
   insert into public.reservations(id,organization_id,property_id,guest_id,confirmation_code,arrival_date,departure_date,adults,children,status,source,currency,total_minor) values('${u(52)}','${org}','${north}','${u(51)}','C1','2027-03-01','2027-03-02',1,0,'confirmed','direct','MXN',0);
   insert into public.guest_mail_deliveries(organization_id,property_id,reservation_id,kind,status) select '${org}','${north}','${u(52)}','manual','sent' from generate_series(1,100)`);
  expect([await allowed(org), await allowed(rival)]).toEqual(["false", "true"]);
  await db.exec(`update public.organization_subscriptions set status='active' where organization_id='${org}'`);
  expect(await allowed(org)).toBe("true");
});

test("attachments are only the kinds of file CALA offers", async () => {
  const save = (contentType: string) =>
    as(owner, () => rows("select public.pms_guest_mail($1::jsonb)", [JSON.stringify({ type: "document.save", organizationId: org, propertyId: north, name: "x", fileName: "x.exe", contentType, size: 10, storagePath: `${org}/${north}/${contentType.replace(/\W/g, "")}/x` })]));
  await expect(save("application/x-msdownload")).rejects.toThrow(/message_documents_kind/);
  await expect(save("text/html")).rejects.toThrow(/message_documents_kind/);
  await save("application/pdf");
});
