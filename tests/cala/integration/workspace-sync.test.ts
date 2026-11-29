import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { defaultWorkspacePreferences } from "@/cala/domain/workspace/preferences";

// pms_sync replaces ~38 table reads: it must return exactly what row-level
// security allows each person, and partial changes must add up to the truth.
let db: PGlite;
type Row = Record<string, unknown>;
type Table = { ids?: string[]; rows: Row[] };
type Sync = { organizationId: string; full: boolean; cursor: string; fingerprint: string; writable: boolean; bell: string; tables: Record<string, Table> };
const u = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const orgs = [u(1), u(2)];
const props = [u(11), u(12), u(21)]; // 11, 12 → org 1 · 21 → org 2
const roles = ["owner", "admin", "manager", "front_desk", "housekeeping", "finance", "viewer"];
const people = roles.flatMap((role, i) => [
  { id: u(100 + i), role, scoped: false },
  { id: u(200 + i), role, scoped: true }, // only property 11
]);
const rival = u(300);

async function root() {
  await db.exec("reset role;select set_config('request.jwt.claim.sub','',false);");
}
async function as<T>(user: string, work: () => Promise<T>) {
  await db.exec(`reset role;select set_config('request.jwt.claim.sub','${user}',false);set role authenticated;`);
  try {
    return await work();
  } finally {
    await root();
  }
}
const sync = (user: string, org: string | null = orgs[0], cursor: string | null = null, mark: string | null = null) =>
  as(user, async () => (await db.query<{ r: Sync }>("select public.pms_sync($1,$2,$3) r", [org, cursor, mark])).rows[0].r);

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
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create table auth.sessions(id uuid primary key,user_id uuid);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated;grant execute on function auth.uid(),auth.jwt() to authenticated;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  for (const id of [...people.map((p) => p.id), rival]) await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@x.mx`]);
  await db.exec(`insert into public.organizations(id,name) values('${orgs[0]}','Uno'),('${orgs[1]}','Dos')`);
  await seed(orgs[0], props[0], 1, people[0].id);
  await seed(orgs[0], props[1], 2, people[0].id);
  const member = "insert into public.organization_members(organization_id,user_id,role_id,all_properties) values($1,$2,(select id from public.roles where key=$3 and organization_id is null),$4)";
  for (const p of people) {
    await db.query(member, [orgs[0], p.id, p.role, !p.scoped]);
    if (p.scoped) await db.query("insert into public.member_property_scopes values($1,$2,$3)", [orgs[0], p.id, props[0]]);
  }
  await db.query(member, [orgs[1], rival, "owner", true]);
  await seed(orgs[1], props[2], 3, rival);
}, 90000);
afterAll(async () => {
  await db?.close();
});

const keyOf: Record<string, string> = { property_settings: "property_id", reservation_trash: "reservation_id", organization_subscriptions: "plan_key" };
test("every role receives exactly what row-level security lets it read", async () => {
  const specs = (await db.query<{ name: string }>("select name from pms_private.sync_spec()")).rows.map((r) => r.name);
  let compared = 0;
  for (const person of people) {
    const full = await sync(person.id);
    expect(full.full).toBe(true);
    for (const name of specs) {
      const got = full.tables[name].rows;
      if (name === "unit_attributes" || name === "rate_day") {
        const visible = await as(person.id, async () => (await db.query<{ n: number }>(`select count(*)::int n from public.${name}`)).rows[0].n);
        const count = name === "rate_day" ? got.reduce((n, g) => n + (g.days as unknown[]).length, 0) : got.length;
        expect(count, `${person.role} ${person.scoped} ${name}`).toBe(visible);
        continue;
      }
      const key = keyOf[name] ?? "id";
      const allowed = await as(person.id, async () => (await db.query<Row>(`select ${key} k from public.${name}`)).rows.map((r) => String(r.k)).sort());
      expect(got.map((r) => String(r[key])).sort(), `${person.role} scoped=${person.scoped} ${name}`).toEqual(allowed);
      compared += allowed.length;
    }
    // Private fields follow their own permission, not just the row.
    const pii = ["owner", "admin", "manager", "front_desk", "finance"].includes(person.role);
    for (const r of full.tables.reservations.rows) {
      expect(r.notes).toBe(pii ? "nota privada" : "");
      expect(r).not.toHaveProperty("total_minor");
      expect(r).toMatchObject({ inventory_type_id: u(Number(String(r.id).slice(-4)) - 5), unit_id: u(Number(String(r.id).slice(-4)) - 4) });
    }
    expect(JSON.stringify(full.tables)).not.toContain(props[2]);
  }
  expect(compared).toBeGreaterThan(300);
});

test("another customer's workspace is refused, with or without a stolen cursor", async () => {
  const mine = await sync(people[0].id);
  await expect(sync(rival, orgs[0])).rejects.toThrow(/FORBIDDEN/);
  await expect(sync(rival, orgs[0], mine.cursor, mine.fingerprint)).rejects.toThrow(/FORBIDDEN/);
  const own = await sync(rival, null, mine.cursor, mine.fingerprint);
  expect(own.organizationId).toBe(orgs[1]);
  expect(own.full).toBe(true); // a foreign fingerprint never yields a partial read
  expect(JSON.stringify(own.tables)).not.toContain(orgs[0]);
  await root();
  await expect(db.query("select public.pms_sync(null,null,null)")).rejects.toThrow(/UNAUTHORIZED/);
  await expect(as(rival, () => db.query("select * from pms_private.workspace_log"))).rejects.toThrow();
});

function apply(state: Record<string, Map<string, Row>>, s: Sync) {
  for (const [name, t] of Object.entries(s.tables)) {
    const id = (r: Row) => String(r.id ?? r[keyOf[name] ?? "id"] ?? JSON.stringify(r));
    if (t.ids && !s.full) {
      const map = (state[name] ??= new Map());
      for (const x of t.ids) map.delete(x);
      for (const r of t.rows) map.set(id(r), r);
    } else state[name] = new Map(t.rows.map((r) => [id(r), r]));
  }
}
const picture = (state: Record<string, Map<string, Row>>) =>
  Object.fromEntries(
    Object.entries(state)
      .filter(([n]) => n !== "team" && n !== "audit_logs")
      .map(([n, m]) => [n, [...m.values()].map((r) => JSON.stringify(r)).sort()]),
  );

test("partial changes always add up to a full read (owner and scoped staff)", async () => {
  const watchers = [people[0], people.find((p) => p.role === "front_desk" && p.scoped)!];
  const states = await Promise.all([{}, {}]) as Record<string, Map<string, Row>>[];
  const last: Sync[] = [];
  for (const [i, w] of watchers.entries()) apply(states[i], (last[i] = await sync(w.id)));
  const id = (n: number, k: number) => u(n * 1000 + k);
  const steps: [string, string][] = [
    ["tasks", `update public.tasks set title='nuevo',version=version+1 where id='${id(1, 12)}'`],
    ["tasks", `insert into public.tasks(organization_id,property_id,kind,title) select '${orgs[0]}','${props[1]}','maintenance','m'||g from generate_series(1,3) g`],
    ["tasks", `delete from public.tasks where title='m2'`],
    ["rate_day", `update public.rate_day set amount_minor=9999 where property_id='${props[0]}' and stay_date='2030-01-04'`],
    ["guests", `insert into public.guests(id,organization_id,first_name,last_name) values('${u(9001)}','${orgs[0]}','Nuevo','Huésped')`],
    // A stay in their property reveals an existing guest to scoped staff.
    ["reservations", `insert into public.reservations(id,organization_id,property_id,guest_id,confirmation_code,arrival_date,departure_date,adults,status,currency,total_minor) values('${u(9002)}','${orgs[0]}','${props[0]}','${u(9001)}','N1','2030-03-01','2030-03-02',1,'confirmed','MXN',1)`],
    ["reservations", `update public.reservations set status='cancelled' where id='${u(9002)}'`],
    ["unit_attributes", `insert into public.unit_attributes(unit_id,key,value_json) values('${id(1, 2)}','bathrooms','1')`],
    ["folio_items", `update public.folio_items set total_minor=7 where id='${id(1, 9)}'`],
    ["organizations", `update public.organizations set name='Uno renombrado' where id='${orgs[0]}'`],
    ["reservations", `insert into public.reservation_units(organization_id,property_id,reservation_id,inventory_type_id,unit_id,rate_plan_id,arrival_date,departure_date,guests_count) values('${orgs[0]}','${props[0]}','${u(9002)}','${id(1, 1)}','${id(1, 2)}','${id(1, 3)}','2030-03-01','2030-03-02',1)`],
    ["reservations", `update public.reservation_units set unit_id=null where reservation_id='${u(9002)}'`],
    ["reservations", `delete from public.reservation_units where reservation_id='${u(9002)}'`],
    ["inventory_blocks", `delete from public.inventory_blocks where id='${id(1, 11)}'`],
    ["tasks", `insert into public.tasks(organization_id,property_id,kind,title) select '${orgs[0]}','${props[0]}','housekeeping','lote'||g from generate_series(1,450) g`],
  ];
  for (const [table, sql] of steps) {
    await root();
    await db.exec(sql);
    for (const [i, w] of watchers.entries()) {
      const s = (last[i] = await sync(w.id, orgs[0], last[i].cursor, last[i].fingerprint));
      expect(s.full, sql).toBe(false);
      // Staff without finance still learn nothing about charges: no rows.
      expect(Object.keys(s.tables), sql).toContain(table);
      expect(Object.keys(s.tables).length, sql).toBeLessThan(4);
      apply(states[i], s);
      const truth: Record<string, Map<string, Row>> = {};
      apply(truth, await sync(w.id));
      expect(picture(states[i]), `${w.role}: ${sql}`).toEqual(picture(truth));
    }
  }
  // Nothing new: the answer is tiny. Row-level, not the whole table.
  const quiet = await sync(watchers[0].id, orgs[0], last[0].cursor, last[0].fingerprint);
  expect(quiet.tables).toEqual({});
  expect(JSON.stringify(quiet).length).toBeLessThan(600);
  await db.exec(`update public.tasks set title='solo uno' where id='${id(1, 12)}'`);
  const one = await sync(watchers[0].id, orgs[0], quiet.cursor, quiet.fingerprint);
  expect(one.tables.tasks.ids).toEqual([id(1, 12)]);
  expect(one.tables.tasks.rows).toHaveLength(1);
  // Another customer's change never shows up here.
  await db.exec(`update public.tasks set title='ajeno' where organization_id='${orgs[1]}'`);
  expect((await sync(watchers[0].id, orgs[0], one.cursor, one.fingerprint)).tables).toEqual({});
});

test("changing someone's role or properties sends everything again, with the new limits", async () => {
  const p = people.find((x) => x.role === "manager" && x.scoped)!;
  const before = await sync(p.id);
  expect(before.tables.payments.rows.length).toBeGreaterThan(0);
  await db.query("update public.organization_members set role_id=(select id from public.roles where key='housekeeping' and organization_id is null) where user_id=$1", [p.id]);
  const after = await sync(p.id, orgs[0], before.cursor, before.fingerprint);
  expect(after.full).toBe(true);
  expect(after.tables.payments.rows).toEqual([]);
  await db.query("update public.organization_members set status='suspended' where user_id=$1", [p.id]);
  await expect(sync(p.id, orgs[0], after.cursor, after.fingerprint)).rejects.toThrow(/FORBIDDEN/);
});

test("old, broken or foreign cursors fall back to a full read", async () => {
  const s = await sync(people[0].id);
  const old = s.cursor.replace(/@\d+$/, `@${Math.floor(Date.now() / 1000) - 24 * 3600}`);
  for (const cursor of [old, "nada", "1:1:@x", "99999999999:99999999999:@9999999999", "'; drop table x;--"])
    expect((await sync(people[0].id, orgs[0], cursor, s.fingerprint)).full, cursor).toBe(true);
});

test("signing out elsewhere closes the session at once", async () => {
  const session = u(7777);
  await db.query("insert into auth.sessions values($1,$2)", [session, people[0].id]);
  await db.exec(`select set_config('request.jwt.claims','{"session_id":"${session}"}',false)`);
  expect((await sync(people[0].id)).full).toBe(true);
  await db.query("delete from auth.sessions where id=$1", [session]);
  await expect(sync(people[0].id)).rejects.toThrow(/UNAUTHORIZED/);
  await expect(as(people[0].id, () => db.query("select public.pms_context(null)"))).rejects.toThrow(/UNAUTHORIZED/);
  await db.exec("select set_config('request.jwt.claims','',false)");
});

test("activity of one stay respects permission and property", async () => {
  const read = (user: string, entity: string) =>
    as(user, async () => (await db.query<{ r: Row[] }>("select public.pms_entity_audits($1,$2) r", [orgs[0], entity])).rows[0].r);
  expect((await read(people[0].id, u(1006))).length).toBe(3);
  expect(await read(people.find((p) => p.role === "housekeeping")!.id, u(1006))).toEqual([]);
  expect(await read(rival, u(1006))).toEqual([]);
});
