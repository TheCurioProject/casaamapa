import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// Nobody loses a customer's data by mistake, with the server's key or with
// someone else's session: it is refused or it can be put back.
let db: PGlite;
 
const u = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ana = u(1), luis = u(2);
const A = u(11), B = u(12), propA = u(21), propB = u(22);
const rows = async <T = any>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args as any[])).rows;
const one = async (sql: string) => Object.values((await rows(sql))[0] ?? {})[0] as any;
const count = (table: string, org = A) => one(`select count(*)::int from ${table} where organization_id='${org}'`);
let key = 0;
async function command(value: object) {
  await db.exec(`select set_config('request.jwt.claim.sub','${ana}',false);set role authenticated`);
  try {
    return (await rows("select public.pms_command($1::jsonb,$2) r", [JSON.stringify({ organizationId: A, propertyId: propA, ...value }), `protect-${++key}`]))[0].r;
  } finally {
    await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;
     alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
     grant usage on schema public to anon,authenticated,service_role;
     create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create table auth.sessions(id uuid primary key,user_id uuid);
     create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
     create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
     grant usage on schema auth to authenticated,anon;grant execute on function auth.uid(),auth.jwt() to authenticated,anon;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  for (const [id, org, prop, n] of [[ana, A, propA, 1], [luis, B, propB, 2]] as const) {
    const k = (i: number) => u(n * 1000 + i);
    await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${n}@x.mx`]);
    await db.exec(`
     insert into public.organizations(id,name) values('${org}','O${n}');
     insert into public.properties(id,organization_id,name,concept) values('${prop}','${org}','P','hotel');
     insert into public.property_settings(property_id,organization_id) values('${prop}','${org}');
     insert into public.organization_members(organization_id,user_id,role_id) values('${org}','${id}',(select id from public.roles where key='owner' and organization_id is null));
     insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values('${k(1)}','${org}','${prop}','T','unit',2,1000),('${k(8)}','${org}','${prop}','Extra','unit',2,1000);
     insert into public.units(id,organization_id,property_id,inventory_type_id,name) values('${k(2)}','${org}','${prop}','${k(1)}','U'),('${k(9)}','${org}','${prop}','${k(8)}','Extra');
     insert into public.unit_attributes(unit_id,key,value_json) values('${k(9)}','beds','2');
     insert into public.rate_plans(id,organization_id,property_id,name) values('${k(3)}','${org}','${prop}','R');
     insert into public.rate_day(organization_id,property_id,rate_plan_id,inventory_type_id,stay_date,amount_minor,currency) select '${org}','${prop}','${k(3)}','${k(8)}',date '2030-01-01'+g,1000,'MXN' from generate_series(0,9) g;
     insert into public.guests(id,organization_id,first_name,last_name) values('${k(4)}','${org}','G','${n}');
     insert into public.message_templates(id,organization_id,property_id,name,locale,subject,body,trigger) values('${k(5)}','${org}','${prop}','m','es','s','b','manual');`);
  }
}, 120000);
afterAll(async () => {
  await db?.close();
});

const stay = { guestId: u(1004), inventoryTypeId: u(1001), unitId: u(1002), ratePlanId: u(1003), arrival: "2030-03-01", departure: "2030-03-03", adults: 2, children: 0, status: "confirmed", notes: "" };

test("every table is guarded, also the ones added later", async () => {
  const without = (trigger: string, where: string) =>
    rows(`select n.nspname||'.'||c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and ${where}
      and not exists(select 1 from pg_trigger g where g.tgrelid=c.oid and g.tgname='${trigger}') order by 1`).then((r) => r.map((x) => x.t));
  // Not kept: what is a copy of something else or useless once gone. A new table goes to one side or the other.
  expect(await without("keep_deleted", "n.nspname='public'")).toEqual(
    ["automation_runs", "billing_events", "ical_events", "idempotency_keys", "inventory_day", "jobs", "notifications", "onboarding_drafts", "outbox_events", "push_subscriptions", "raw_provider_events", "webhook_receipts", "workspace_preferences"].map((t) => "public." + t),
  );
  expect(await without("refuse_truncate", "n.nspname in ('public','site')")).toEqual([]);
});

test("the server's key cannot read, change or empty tables: only what it uses", async () => {
  const granted = await rows(`select table_name||':'||string_agg(lower(privilege_type),',' order by privilege_type) g from information_schema.role_table_grants
    where grantee='service_role' and table_schema in ('public','pms_private','site') group by table_name order by 1`);
  expect(granted.map((r) => r.g)).toEqual(["billing_events:insert,select", "organization_members:select", "organization_subscriptions:insert,select,update", "role_permissions:select", "roles:select"]);
  await db.exec("set role service_role");
  for (const sql of ["delete from public.guests", "update public.reservations set status='cancelled'", "truncate public.payments", "delete from public.organizations", "select * from pms_private.deleted_rows", "delete from pms_private.deleted_rows", "update pms_private.workspace_closures set erase_at=now()", `select pms_private.delete_workspace('${A}')`])
    await expect(db.query(sql), sql).rejects.toThrow(/permission denied/);
  await db.exec("reset role");
  // Everything the code does with that key directly on tables.
  const used = new Set<string>();
  for (const file of ["account", "account-mail"]) for (const m of readFileSync(`lib/cala/${file}.ts`, "utf8").matchAll(/\.from\("(\w+)"\)/g)) used.add(m[1]);
  for (const t of used) expect(granted.map((r) => r.g.split(":")[0])).toContain(t);
});

test("not even the SQL editor empties, drops or rewrites customers' data by mistake", async () => {
  for (const [sql, refusal] of [
    ["delete from public.guests", /MASS_DELETE_BLOCKED/],
    [`delete from public.guests where organization_id='${A}'`, /MASS_DELETE_BLOCKED/],
    [`delete from public.properties where id='${propA}'`, /MASS_DELETE_BLOCKED|foreign key/],
    ["delete from public.units", /MASS_DELETE_BLOCKED|foreign key/],
    ["delete from public.message_templates", /MASS_DELETE_BLOCKED/],
    ["delete from public.rate_day", /MASS_DELETE_BLOCKED/],
    ["delete from public.role_permissions", /MASS_DELETE_BLOCKED/],
    ["delete from public.organization_members", /MASS_DELETE_BLOCKED/],
    ["update public.guests set notes=''", /MASS_UPDATE_BLOCKED/],
    ["update public.units set active=false", /MASS_UPDATE_BLOCKED/],
    ["truncate public.guests cascade", /TRUNCATE_BLOCKED/],
    ["drop table public.payments cascade", /DROP_BLOCKED/],
    ["drop schema site cascade", /DROP_BLOCKED/],
    ["alter table public.guests drop column notes", /DROP_BLOCKED/],
    [`delete from auth.users where id='${ana}'`, /ACCOUNT_IN_USE/],
    ["delete from auth.users", /ACCOUNT_IN_USE/],
  ] as const)
    await expect(db.exec(sql), sql).rejects.toThrow(refusal);
  expect([await count("public.guests"), await count("public.guests", B), await count("public.message_templates")]).toEqual([1, 1, 1]);
  // One customer, one at a time, is normal work.
  await db.exec(`update public.guests set notes='ok' where organization_id='${A}'`);
  // On purpose it can be done.
  await db.exec("begin;set local cala.allow='bulk';update public.units set active=true;rollback");
});

test("what people delete in the panel can be put back as it was", async () => {
  const since = await one("select clock_timestamp()::text");
  const rest = async () => ({
    units: await rows(`select * from public.units where organization_id='${A}' order by id`),
    types: await rows(`select * from public.inventory_types where organization_id='${A}' order by id`),
    rates: await rows(`select * from public.rate_day where organization_id='${A}' order by id`),
    attributes: await rows("select * from public.unit_attributes order by unit_id"),
    templates: await rows(`select * from public.message_templates where organization_id='${A}'`),
  });
  const before = await rest();
  await command({ type: "room.delete", id: u(1009), version: 1 });
  await command({ type: "template.delete", id: u(1005), version: 1 });
  expect(await count("public.units")).toBe(1);
  expect(await count("public.rate_day")).toBe(0);
  expect((await rows(`select distinct actor from pms_private.deleted_rows where organization_id='${A}'`)).map((r) => r.actor)).toEqual([ana]);
  expect(await one(`select pms_private.recover_deleted('${A}','${since}')`)).toMatchObject({ pending: 0, restored: 14 });
  expect(await rest()).toEqual(before);
  // Twice does nothing.
  expect(await one(`select pms_private.recover_deleted('${A}','${since}')`)).toMatchObject({ restored: 0, pending: 0 });
});

test("a stay deleted for good comes back with its money, quietly", async () => {
  const { id } = await command({ type: "reservation.save", ...stay });
  await command({ type: "reservation.save", ...stay, id, version: 1, adults: 1 });
  await command({ type: "payment.record", reservationId: id, concept: "payment", method: "cash", status: "succeeded", amountMinor: 700, paidOn: "2030-03-01", note: "" });
  const shape = async () => ({
    stay: await rows("select id,confirmation_code,guest_id,total_minor,adults from public.reservations where id=$1", [id]),
    units: (await rows("select unit_id,guests_count from public.reservation_units where reservation_id=$1", [id])),
    money: await rows("select amount_minor,note from public.payments where reservation_id=$1", [id]),
    charges: await rows("select i.total_minor from public.folio_items i join public.folios f on f.id=i.folio_id where f.reservation_id=$1", [id]),
  });
  const before = await shape();
  const bells = await one("select count(*)::int from public.notifications");
  const since = await one("select clock_timestamp()::text");
  await command({ type: "reservation.delete", id });
  await command({ type: "reservation.purge", id });
  expect((await shape()).stay).toEqual([]);
  expect(await one(`select pms_private.recover_deleted('${A}','${since}')`)).toMatchObject({ pending: 0 });
  expect(await shape()).toEqual(before);
  expect(await one("select count(*)::int from public.notifications")).toBe(bells);
});

test("saving a stay many times keeps no noise, and the copies last 30 days", async () => {
  expect(await one("select count(*)::int from pms_private.deleted_rows where tbl='public.reservation_units'")).toBeGreaterThan(0);
  await expect(db.exec("delete from pms_private.deleted_rows")).rejects.toThrow(/PROTECTED_COPY/);
  await expect(db.exec("update pms_private.deleted_rows set data='{}'")).rejects.toThrow(/PROTECTED_COPY/);
  await expect(db.exec("truncate pms_private.deleted_rows")).rejects.toThrow(/TRUNCATE_BLOCKED/);
  await db.exec("begin;set local cala.allow='bulk';update pms_private.deleted_rows set at=now()-interval '2 hours';commit;select public.pms_service_housekeeping()");
  expect(await one("select count(*)::int from pms_private.deleted_rows where tbl='public.reservation_units'")).toBe(0);
  const left = await one("select count(*)::int from pms_private.deleted_rows");
  expect(left).toBeGreaterThan(5);
  await db.exec("begin;set local cala.allow='bulk';update pms_private.deleted_rows set at=now()-interval '31 days';commit;select public.pms_service_housekeeping()");
  expect(await one("select count(*)::int from pms_private.deleted_rows")).toBe(0);
});

test("erasing one workspace takes its copies, and one that fails does not stop the rest", async () => {
  await db.exec(`delete from public.message_templates where id='${u(2005)}'`);
  await rows("select public.pms_service_account_delete($1,$2)", [luis, `{${B}}`]);
  await db.exec("update pms_private.workspace_closures set erase_at=now()-interval '1 minute'");
  // Something that refuses: it is tried again later and the queue goes on.
  await db.exec("create function pms_private.boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;create trigger boom before delete on public.organizations for each row execute function pms_private.boom()");
  expect(await one("select public.pms_service_account_purges(5)")).toEqual([]);
  expect(await count("public.guests", B)).toBe(1);
  expect(await one("select erase_at>now() from pms_private.workspace_closures")).toBe(true);
  await db.exec("drop trigger boom on public.organizations;update pms_private.workspace_closures set erase_at=now()-interval '1 minute'");
  expect((await one("select public.pms_service_account_purges(5)")).map((p: any) => p.kind).sort()).toEqual(["files", "user"]);
  expect(await one(`select count(*)::int from pms_private.deleted_rows where organization_id='${B}'`)).toBe(0);
  await db.exec(`delete from auth.users where id='${luis}'`);
  expect(await count("public.guests")).toBe(1);
});
