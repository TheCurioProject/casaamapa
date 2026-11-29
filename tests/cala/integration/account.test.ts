import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { defaultWorkspacePreferences } from "@/cala/domain/workspace/preferences";

// "Mi cuenta": changing e-mail and deleting an account, as the database enforces them.
let db: PGlite;
const u = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const owner = u(1), helper = u(2), shared = u(3), rival = u(4);
const mine = u(11), other = u(12);
const props = [u(21), u(22)];

async function rpc<T>(name: string, ...args: unknown[]) {
  const marks = args.map((_, i) => `$${i + 1}`).join(",");
  return (await db.query<{ r: T }>(`select public.${name}(${marks}) r`, args)).rows[0].r;
}
const one = async (sql: string, args: unknown[] = []) => (await db.query<{ v: unknown }>(sql, args)).rows[0]?.v;

/** Seeds one property with something in every table the panel reads. */
async function seed(org: string, prop: string, n: number, author: string) {
  const id = (k: number) => u(n * 1000 + k);
  await db.exec(`
   insert into public.properties(id,organization_id,name,concept) values('${prop}','${org}','P${n}','hotel');
   insert into public.property_settings(property_id,organization_id) values('${prop}','${org}');
   insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values('${id(1)}','${org}','${prop}','T','unit',2,1000);
   insert into public.units(id,organization_id,property_id,inventory_type_id,name) values('${id(2)}','${org}','${prop}','${id(1)}','U');
   insert into public.unit_attributes(unit_id,key,value_json) values('${id(2)}','beds','2');
   insert into public.rate_plans(id,organization_id,property_id,name) values('${id(3)}','${org}','${prop}','R');
   insert into public.rate_day(organization_id,property_id,rate_plan_id,inventory_type_id,stay_date,amount_minor,currency) select '${org}','${prop}','${id(3)}','${id(1)}',date '2030-01-01'+g,1000+g,'MXN' from generate_series(0,9) g;
   insert into public.guests(id,organization_id,first_name,last_name,notes) values('${id(4)}','${org}','G','${n}','secreto'),('${id(5)}','${org}','Sin','Estancia','x');
   insert into public.reservations(id,organization_id,property_id,guest_id,confirmation_code,arrival_date,departure_date,adults,status,currency,total_minor,notes) values('${id(6)}','${org}','${prop}','${id(4)}','C${n}','2030-01-01','2030-01-03',2,'confirmed','MXN',2000,'nota privada');
   insert into public.reservation_units(id,organization_id,property_id,reservation_id,inventory_type_id,unit_id,rate_plan_id,arrival_date,departure_date,guests_count) values('${id(7)}','${org}','${prop}','${id(6)}','${id(1)}','${id(2)}','${id(3)}','2030-01-01','2030-01-03',2);
   insert into public.folios(id,organization_id,property_id,reservation_id,currency) values('${id(8)}','${org}','${prop}','${id(6)}','MXN');
   insert into public.folio_items(id,organization_id,property_id,folio_id,type,description,unit_amount_minor,total_minor,service_date) values('${id(9)}','${org}','${prop}','${id(8)}','room','x',2000,2000,'2030-01-01');
   insert into public.payments(id,organization_id,property_id,reservation_id,provider,provider_payment_id,amount_minor,currency,status) values('${id(10)}','${org}','${prop}','${id(6)}','manual','p${n}',500,'MXN','succeeded');
   insert into public.inventory_blocks(id,organization_id,property_id,unit_id,start_date,end_date,reason) values('${id(11)}','${org}','${prop}','${id(2)}','2030-02-01','2030-02-03','b');
   insert into public.tasks(id,organization_id,property_id,kind,title) values('${id(12)}','${org}','${prop}','housekeeping','t');
   insert into public.channel_connections(id,organization_id,property_id,provider,name) values('${id(13)}','${org}','${prop}','other','c');
   insert into public.channel_mappings(id,organization_id,property_id,connection_id,inventory_type_id,rate_plan_id,external_id) values('${id(14)}','${org}','${prop}','${id(13)}','${id(1)}','${id(3)}','e');
   insert into public.automation_rules(id,organization_id,property_id,name,trigger,action) values('${id(15)}','${org}','${prop}','a','reservation.created','create_task');
   insert into public.conversations(id,organization_id,property_id,reservation_id) values('${id(16)}','${org}','${prop}','${id(6)}');
   insert into public.message_templates(id,organization_id,property_id,name,locale,subject,body,trigger) values('${id(18)}','${org}','${prop}','m','es','s','b','manual');
   insert into public.reservation_trash(reservation_id,organization_id,property_id,previous_status) values('${id(6)}','${org}','${prop}','confirmed');
   insert into public.workspace_preferences(organization_id,user_id,preferences) values('${org}','${author}','${JSON.stringify(defaultWorkspacePreferences)}') on conflict do nothing;
   insert into public.onboarding_drafts(organization_id,user_id) values('${org}','${author}') on conflict do nothing;
  `);
  for (const [k, type] of ["migration", "channel_sync", "report", "payment", "automation"].entries())
    await db.query("insert into public.jobs(id,organization_id,property_id,actor_id,type) values($1,$2,$3,$4,$5)", [id(30 + k), org, prop, author, type]);
  for (let k = 0; k < 3; k++)
    await db.query("insert into public.audit_logs(organization_id,property_id,actor_id,action,entity_type,entity_id,request_id) values($1,$2,$3,'x','x',$4,'r')", [org, k ? prop : null, author, id(6)]);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;grant usage on schema auth to authenticated;grant execute on function auth.uid(),auth.jwt() to authenticated;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  for (const id of [owner, helper, shared, rival]) await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@x.mx`]);
  await db.exec(`insert into public.organizations(id,name) values('${mine}','Mía'),('${other}','Ajena')`);
  await seed(mine, props[0], 1, owner);
  await seed(other, props[1], 2, rival);
  const member = "insert into public.organization_members(organization_id,user_id,role_id,all_properties) values($1,$2,(select id from public.roles where key=$3 and organization_id is null),$4)";
  for (const [org, id, role] of [[mine, owner, "owner"], [mine, helper, "manager"], [mine, shared, "viewer"], [other, rival, "owner"], [other, shared, "front_desk"]])
    await db.query(member, [org, id, role, true]);
  await db.exec(`
   insert into public.organization_subscriptions(organization_id,plan_key,status,stripe_customer_id,stripe_subscription_id,billing_email)
    values('${mine}','pro','active','cus_1','sub_1','${owner}@x.mx'),('${other}','pro','active','cus_2','sub_2','${rival}@x.mx');
   insert into public.billing_events(id,type,organization_id) values('evt_1','invoice.paid','${mine}');
   insert into public.notifications(organization_id,property_id,user_id,kind,title,dedupe_key) values('${mine}','${props[0]}','${shared}','system','Hola','k1');
   insert into public.message_documents(organization_id,property_id,name,file_name,content_type,size_bytes,storage_path,created_by)
    values('${other}','${props[1]}','Guía','g.pdf','application/pdf',10,'${other}/${props[1]}/x/g.pdf','${shared}');
  `);
}, 90000);
afterAll(async () => {
  await db?.close();
});

test("nobody but the server may call these functions", async () => {
  const open = (await db.query<{ f: string }>(
    `select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where (p.proname ~ '^pms_service_(email_change|account|workspace_deleted)' or p.proname in ('delete_workspace','closing_workspaces'))
      and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute'))`,
  )).rows;
  expect(open).toEqual([]);
  expect(await one("select has_function_privilege('service_role','public.pms_service_account_delete(uuid,uuid[],text,text)','execute') v")).toBe(true);
});

test("e-mail change: cooldown, daily limit, five attempts, expiry and one use", async () => {
  const later = (what: string) => db.exec(`update pms_private.email_changes set ${what} where user_id='${owner}'`);
  expect(await rpc("pms_service_email_change_check", owner, "a")).toEqual({ status: "missing" });
  expect(await rpc("pms_service_email_change_start", owner, " Nuevo@X.mx ", "good")).toBe("ok");
  expect(await rpc("pms_service_email_change_start", owner, "otro@x.mx", "b")).toBe("cooldown");
  expect((await rpc<{ pendingEmail: string }>("pms_service_account_overview", owner)).pendingEmail).toBe("nuevo@x.mx");
  for (let i = 0; i < 5; i++) expect(await rpc("pms_service_email_change_check", owner, "bad")).toEqual({ status: "invalid" });
  expect(await rpc("pms_service_email_change_check", owner, "good")).toEqual({ status: "locked" });

  await later("sent_at=now()-interval '2 minutes'");
  expect(await rpc("pms_service_email_change_start", owner, "nuevo@x.mx", "second")).toBe("ok");
  await later("expires_at=now()-interval '1 second'");
  expect(await rpc("pms_service_email_change_check", owner, "second")).toEqual({ status: "expired" });
  await later("expires_at=now()+interval '1 minute'");
  expect(await rpc("pms_service_email_change_check", owner, "second")).toEqual({ status: "ok", email: "nuevo@x.mx" });
  expect(await rpc("pms_service_email_change_check", owner, "second")).toEqual({ status: "missing" });

  await later("sent_at=now()-interval '2 minutes',sends=8");
  expect(await rpc("pms_service_email_change_start", owner, "nuevo@x.mx", "third")).toBe("limit");
  await later("window_start=now()-interval '25 hours'");
  expect(await rpc("pms_service_email_change_start", owner, "nuevo@x.mx", "third")).toBe("ok");
  await rpc("pms_service_email_change_cancel", owner);
  expect(await rpc("pms_service_email_change_check", owner, "third")).toEqual({ status: "missing" });
});

test("a new e-mail moves the billing of the workspaces that person owns, and no other", async () => {
  await db.exec(`update public.organization_subscriptions set billing_email='${owner}@x.mx' where organization_id='${other}'`);
  expect(await rpc("pms_service_account_changed", owner, `${owner}@X.mx`, "nuevo@x.mx")).toEqual(["cus_1"]);
  expect(await one("select billing_email v from public.organization_subscriptions where organization_id=$1", [mine])).toBe("nuevo@x.mx");
  expect(await one("select billing_email v from public.organization_subscriptions where organization_id=$1", [other])).toBe(`${owner}@x.mx`);
  expect(await rpc("pms_service_account_changed", helper)).toEqual([]);
});

test("the overview says what closes and what stays", async () => {
  type W = { id: string; closes: boolean; members: number; reservations: number; customer: string };
  const own = (await rpc<{ workspaces: W[] }>("pms_service_account_overview", owner)).workspaces;
  expect(own).toMatchObject([{ id: mine, closes: true, members: 2, properties: 1, reservations: 1, customer: "cus_1" }]);
  const both = (await rpc<{ workspaces: W[] }>("pms_service_account_overview", shared)).workspaces;
  expect(both.map((w) => [w.id, w.closes]).sort()).toEqual([[mine, false], [other, false]]);
});

test("no foreign keys in a circle: any workspace can be emptied, whatever it holds", async () => {
  const edges = (await db.query<{ a: string; b: string }>(
    `select c.conrelid::regclass::text a, c.confrelid::regclass::text b from pg_constraint c
     where c.contype='f' and c.conrelid<>c.confrelid and c.confdeltype in ('a','r') and c.connamespace in ('public'::regnamespace,'pms_private'::regnamespace)`,
  )).rows;
  let left = edges;
  for (;;) {
    const referenced = new Set(left.map((e) => e.b));
    const next = left.filter((e) => referenced.has(e.a));
    if (next.length === left.length) break;
    left = next;
  }
  expect(left).toEqual([]);
  // Tables that hold a workspace's rows without saying whose: each has its own line in delete_workspace or goes by cascade.
  const without = (await db.query<{ t: string }>(
    `select distinct c.conrelid::regclass::text t from pg_constraint c where c.contype='f' and c.confdeltype in ('a','r')
     and c.connamespace in ('public'::regnamespace,'pms_private'::regnamespace) and c.confrelid::regclass::text not in ('permissions','amenities','plans')
     and not exists(select 1 from pg_attribute a where a.attrelid=c.conrelid and a.attname='organization_id' and not a.attisdropped) order by 1`,
  )).rows.map((r) => r.t);
  // The site_* maps belong to the legacy website and stay empty. A coupon's uses
  // stay counted: the workspace and the person are only forgotten in them.
  expect(without).toEqual(["pms_private.site_block_map", "pms_private.site_booking_map", "pms_private.trial_coupon_uses", "role_permissions", "unit_attributes"]);
  // Deleting a person is never blocked by what they authored.
  expect((await db.query("select 1 from pg_constraint where contype='f' and confrelid='auth.users'::regclass and confdeltype in ('a','r')")).rows).toEqual([]);
});

test("it refuses to delete anything but what was shown", async () => {
  await expect(rpc("pms_service_account_delete", owner, [])).rejects.toThrow(/ACCOUNT_CHANGED/);
  await expect(rpc("pms_service_account_delete", owner, [mine, other])).rejects.toThrow(/ACCOUNT_CHANGED/);
  await expect(rpc("pms_service_account_delete", helper, [mine])).rejects.toThrow(/ACCOUNT_CHANGED/);
  expect(await one("select count(*)::int v from public.reservations")).toBe(2);
});

const until = (org: string, when: string) => db.query(`update pms_private.workspace_closures set erase_at=now()${when} where organization_id=$1`, [org]);
const status = (org: string) => one("select status v from public.organizations where id=$1", [org]);

test("closing: nobody enters, nothing is lost, and its owner takes it back within 7 days", async () => {
  const before = await one("select count(*)::int v from public.reservations where organization_id=$1", [mine]);
  expect(await rpc("pms_service_account_delete", owner, [mine], "price", "x")).toMatchObject({ closed: 1 });
  expect(await status(mine)).toBe("closing");
  expect(Number(await one("select round(extract(epoch from erase_at-now())/86400) v from pms_private.workspace_closures"))).toBe(7);
  for (const person of [owner, helper]) {
    await db.exec(`select set_config('request.jwt.claim.sub','${person}',false);set role authenticated`);
    await expect(db.query("select public.pms_context($1)", [mine])).rejects.toThrow(/FORBIDDEN/);
    expect((await db.query("select id from public.guests where organization_id=$1", [mine])).rows).toEqual([]);
    await db.exec("reset role;select set_config('request.jwt.claim.sub','',false)");
  }
  // Nothing works by itself meanwhile, and nobody is charged nor erased early.
  expect(await one("select pms_private.subscription_writable($1) v", [mine])).toBe(false);
  expect(await rpc("pms_service_workspace_deleted", mine)).toBe(true);
  expect(await rpc("pms_service_account_purges", 10)).toEqual([]);
  expect((await rpc<{ workspaces: unknown[] }>("pms_service_account_overview", owner)).workspaces).toEqual([]);
  // Stripe's own notice adds no second answer, with a name.
  expect(await rpc("pms_service_cancellation_record", mine, "subscription", "stripe")).toEqual({ id: null, created: false });
  // Only whoever closed it can take it back.
  expect(await rpc("pms_service_workspace_closure", helper)).toEqual([]);
  expect(await rpc("pms_service_workspace_restore", helper)).toBe(0);
  expect(await rpc("pms_service_workspace_closure", owner)).toMatchObject([{ name: "Mía" }]);
  expect(await rpc("pms_service_workspace_restore", owner)).toBe(1);
  expect(await status(mine)).toBe("active");
  expect(await one("select count(*)::int v from public.reservations where organization_id=$1", [mine])).toBe(before);
  expect(await one("select reverted_at is not null v from pms_private.cancellations where kind='account'")).toBe(true);
  expect(await rpc("pms_service_workspace_deleted", mine)).toBe(false);
  await db.exec("set cala.allow='erase';delete from pms_private.cancellations;reset cala.allow");
});

test("an owner's deletion leaves no trace of the workspace and does not touch the neighbour", async () => {
  const tables = (await db.query<{ t: string }>(
    "select format('%I.%I',n.nspname,c.relname) t from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and n.nspname in ('public','pms_private','site') and c.relname not in ('account_purges','workspace_log')",
  )).rows.map((r) => r.t);
  const count = async (needle: string) => {
    const found: Record<string, number> = {};
    for (const t of tables) {
      const n = Number(await one(`select count(*)::int v from ${t} x where x::text like $1`, [`%${needle}%`]));
      if (n) found[t] = n;
    }
    return found;
  };
  const neighbour = await count(other);
  expect(Object.keys(await count(mine)).length).toBeGreaterThan(25);
  expect(await rpc("pms_service_account_delete", owner, [mine])).toMatchObject({ closed: 1 });
  await until(mine, "+interval '1 minute'");
  await rpc("pms_service_account_purges", 1);
  expect(await status(mine)).toBe("closing");
  // Its days are over.
  await until(mine, "-interval '1 minute'");
  await db.exec("begin;select pms_private.erase_due_workspace()");
  // Triggers left for the end of the transaction (legacy website) run here.
  await db.exec("set constraints all immediate; commit");
  for (const needle of [mine, props[0]]) expect(await count(needle)).toEqual({});
  expect(await one("select count(*)::int v from pms_private.workspace_log where organization_id=$1", [mine])).toBe(0);
  expect(await one("select organization_id v from public.billing_events where id='evt_1'")).toBeNull();
  expect(await count(other)).toEqual(neighbour);
  expect(await rpc("pms_service_workspace_deleted", mine)).toBe(true);
  expect(await rpc("pms_service_workspace_deleted", other)).toBe(false);
});

test("what is left outside the database is queued, retried and done once", async () => {
  type P = { kind: string; ref: string };
  const sort = (list: P[]) => list.map((p) => `${p.kind}:${p.ref}`).sort();
  // The person with another workspace keeps their account.
  const first = await rpc<P[]>("pms_service_account_purges", 10);
  expect(sort(first)).toEqual([`files:${mine}`, `user:${owner}`, `user:${helper}`].sort());
  expect(await rpc("pms_service_account_purges", 10)).toEqual([]);
  await db.exec(`delete from auth.users where id='${owner}'`);
  await rpc("pms_service_account_purged", "user", owner);
  await rpc("pms_service_account_purged", "files", mine);
  // Someone else invited the teammate before their account was removed: kept.
  await db.query("insert into public.organization_members(organization_id,user_id,role_id) values($1,$2,(select id from public.roles where key='viewer' and organization_id is null))", [other, helper]);
  await db.exec("update pms_private.account_purges set next_at=now()-interval '1 minute'");
  expect(await rpc("pms_service_account_purges", 10)).toEqual([]);
  expect(await rpc("pms_service_workspace_deleted", mine)).toBe(true);
});

test("a team member leaves; the workspace and what they wrote stay", async () => {
  expect(await rpc("pms_service_account_delete", shared, [])).toEqual({ closed: 0, eraseAt: null });
  expect(await rpc("pms_service_account_purges", 10)).toEqual([{ kind: "user", ref: shared }]);
  await db.exec(`delete from auth.users where id='${shared}'`);
  expect(await one("select created_by v from public.message_documents where organization_id=$1", [other])).toBe(shared);
  expect(await one("select count(*)::int v from public.organization_members where organization_id=$1", [other])).toBe(2);
});
