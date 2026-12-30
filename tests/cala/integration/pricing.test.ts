import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// CALA Intelligence: limits per room type and applying the prices a hotel chose
// (ported from the standalone CALA; no paid plans here).
let db: PGlite;
const u = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ana = u(1), beto = u(2), caro = u(3);
async function as<T>(user: string | null, work: () => Promise<T>, role?: string) {
  await db.exec(`reset role;select set_config('request.jwt.claim.sub','${user ?? ""}',false);${role ? `set role ${role};` : user ? "set role authenticated;" : ""}`);
  try {
    return await work();
  } finally {
    await db.exec("reset role;select set_config('request.jwt.claim.sub','',false);");
  }
}
const call = async (sql: string, args: unknown[] = []) => (await db.query<{ r: any }>(sql, args as any[])).rows[0]?.r;
const server = <T = any>(sql: string, args: unknown[] = []) => as<T>(null, () => call(sql, args), "service_role");
const A = { org: u(50), prop: u(100), type: u(101), type2: u(102), plan: u(110) };
const B = { org: u(60), prop: u(200), type: u(201) };
const pricing = (user: string, type: string, value: object = {}, prop = A.prop, org?: string) =>
  as(user, () => call("select public.pms_pricing($1::jsonb) r", [JSON.stringify({ type, organizationId: org ?? A.org, propertyId: prop, value })]));
let today = "";
const day = (n: number) => new Date(Date.parse(today + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const rate = (date: string, type = A.type) =>
  call(`select jsonb_build_object('amount',amount_minor,'min',min_stay,'closed',closed,'version',version) r from public.rate_day where rate_plan_id='${A.plan}' and inventory_type_id='${type}' and stay_date='${date}'`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;
     alter default privileges in schema public grant all on functions to anon,authenticated,service_role;
     grant usage on schema public to anon,authenticated,service_role;
     create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create table auth.sessions(id uuid primary key,user_id uuid);
     create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
     create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
     grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  for (const [id, name] of [[ana, "ana"], [beto, "beto"], [caro, "caro"]])
    await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)", [id, `${name}@x.mx`, JSON.stringify({ name })]);
  today = await call("select ((now() at time zone 'America/Mexico_City')::date)::text r");
  await db.exec(`
   insert into public.organizations(id,name) values('${A.org}','Casa Brisa'),('${B.org}','Hotel Luna');
   insert into public.organization_members(organization_id,user_id,role_id) values
    ('${A.org}','${ana}',(select id from public.roles where key='owner' and organization_id is null)),
    ('${B.org}','${beto}',(select id from public.roles where key='owner' and organization_id is null));
   insert into public.properties(id,organization_id,name,concept,city) values('${A.prop}','${A.org}','Casa Brisa','hotel','Chacala'),('${B.prop}','${B.org}','Hotel Luna','hotel','Sayulita');
   insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values
    ('${A.type}','${A.org}','${A.prop}','Suite','unit',2,200000),('${A.type2}','${A.org}','${A.prop}','Cabaña','unit',4,150000),
    ('${B.type}','${B.org}','${B.prop}','Doble','unit',2,100000);
   insert into public.rate_plans(id,organization_id,property_id,name) values('${A.plan}','${A.org}','${A.prop}','Estándar');
   insert into public.rate_day(organization_id,property_id,rate_plan_id,inventory_type_id,stay_date,amount_minor,currency,min_stay,closed,cta)
    values('${A.org}','${A.prop}','${A.plan}','${A.type}','${day(3)}',200000,'MXN',2,false,true);
   insert into public.organization_members(organization_id,user_id,role_id) select '${A.org}','${caro}',id from public.roles where key='front_desk' and organization_id is null limit 1;
  `);
}, 180000);
afterAll(async () => {
  await db?.close();
});

test("reading is for members of the workspace; changing needs rates.write", async () => {
  expect(await pricing(ana, "read")).toMatchObject({ allowed: true, today, rules: [] });
  await expect(pricing(beto, "read")).rejects.toThrow(/FORBIDDEN/);
  // Another workspace's property, under this workspace's id, is not found either.
  await expect(pricing(ana, "read", {}, B.prop)).rejects.toThrow(/FORBIDDEN/);
  await expect(pricing(caro, "rules.save", { inventoryTypeId: A.type, floorMinor: 150000 })).rejects.toThrow(/permission|FORBIDDEN/i);
});

test("limits per room type: validated, versioned and audited", async () => {
  await expect(pricing(ana, "rules.save", { inventoryTypeId: B.type, floorMinor: 150000 })).rejects.toThrow(/NOT_FOUND/);
  await expect(pricing(ana, "rules.save", { inventoryTypeId: A.type, floorMinor: 300000, ceilingMinor: 200000 })).rejects.toThrow(/VALIDATION/);
  await expect(pricing(ana, "rules.save", { inventoryTypeId: A.type, maxStepBps: 9000 })).rejects.toThrow(/VALIDATION/);
  await expect(pricing(ana, "rules.save", { inventoryTypeId: A.type, roundingMinor: 777 })).rejects.toThrow(/VALIDATION/);
  await expect(pricing(ana, "rules.save", { inventoryTypeId: A.type, style: "wild" })).rejects.toThrow(/VALIDATION/);
  await pricing(ana, "rules.save", { inventoryTypeId: A.type, floorMinor: 150000, ceilingMinor: 320000, maxStepBps: 1500, roundingMinor: 5000, style: "conservative" });
  await expect(pricing(ana, "rules.save", { inventoryTypeId: A.type, floorMinor: 160000 })).rejects.toThrow(/VERSION_CONFLICT/);
  await pricing(ana, "rules.save", { inventoryTypeId: A.type, floorMinor: 160000, ceilingMinor: 320000, version: 1 });
  const { rules } = await pricing(ana, "read");
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatchObject({ inventoryTypeId: A.type, floorMinor: 160000, ceilingMinor: 320000, maxStepBps: 2000, roundingMinor: 1000, style: "balanced", version: 2 });
  expect(await call(`select count(*)::int r from public.audit_logs where action='pricing.rules' and organization_id='${A.org}'`)).toBe(2);
});

test("applying changes only the price of each night, never its restrictions", async () => {
  const before = await rate(day(3));
  const result = await pricing(ana, "apply", {
    ratePlanId: A.plan,
    nights: [
      { inventoryTypeId: A.type, date: day(3), amountMinor: 230000, version: before.version },
      { inventoryTypeId: A.type2, date: day(4), amountMinor: 165000, version: 0 },
    ],
  });
  expect(result).toEqual({ applied: 2 });
  expect(await rate(day(3))).toMatchObject({ amount: 230000, min: 2, closed: false, version: before.version + 1 });
  expect(await rate(day(4), A.type2)).toMatchObject({ amount: 165000, min: 1, version: 1 });
  expect(await call(`select count(*)::int r from public.outbox_events where type='rates.changed' and organization_id='${A.org}'`)).toBe(1);
  expect(await call(`select after_json->>'message' r from public.audit_logs where action='pricing.apply' and organization_id='${A.org}'`)).toBe("2 precios sugeridos aplicados");
});

test("a price someone changed meanwhile stops the whole batch", async () => {
  await expect(
    pricing(ana, "apply", {
      ratePlanId: A.plan,
      nights: [
        { inventoryTypeId: A.type, date: day(5), amountMinor: 210000, version: 0 },
        { inventoryTypeId: A.type, date: day(3), amountMinor: 999000, version: 1 },
      ],
    }),
  ).rejects.toThrow(/VERSION_CONFLICT/);
  expect(await rate(day(5))).toBeUndefined();
  expect((await rate(day(3))).amount).toBe(230000);
});

test("past nights, other workspaces' rooms, odd amounts and huge batches are refused", async () => {
  const one = (n: object) => pricing(ana, "apply", { ratePlanId: A.plan, nights: [{ inventoryTypeId: A.type, date: day(6), amountMinor: 200000, version: 0, ...n }] });
  await expect(one({ date: day(-1) })).rejects.toThrow(/VALIDATION/);
  await expect(one({ date: day(800) })).rejects.toThrow(/VALIDATION/);
  await expect(one({ amountMinor: 0 })).rejects.toThrow(/VALIDATION/);
  await expect(one({ date: "mañana" })).rejects.toThrow(/VALIDATION/);
  await expect(one({ inventoryTypeId: B.type })).rejects.toThrow(/NOT_FOUND/);
  await expect(pricing(ana, "apply", { ratePlanId: u(999), nights: [{ inventoryTypeId: A.type, date: day(6), amountMinor: 200000 }] })).rejects.toThrow(/NOT_FOUND/);
  const many = Array.from({ length: 401 }, (_, i) => ({ inventoryTypeId: A.type, date: day(10 + i), amountMinor: 200000, version: 0 }));
  await expect(pricing(ana, "apply", { ratePlanId: A.plan, nights: many })).rejects.toThrow(/VALIDATION|COMMAND_TOO_LARGE/);
  await expect(pricing(caro, "apply", { ratePlanId: A.plan, nights: [{ inventoryTypeId: A.type, date: day(6), amountMinor: 200000 }] })).rejects.toThrow(/permission|FORBIDDEN/i);
});

test("visitors never reach the function", async () => {
  await expect(as(null, () => call("select public.pms_pricing('{}'::jsonb) r"), "anon")).rejects.toThrow(/permission denied/);
  await expect(as(ana, () => call(`select count(*) r from pms_private.pricing_rules`))).rejects.toThrow(/permission denied/);
});

// Precio por lote: all or nothing.
const batch = (user: string, types: unknown, over: object = {}) =>
  as(user, () => call("select public.pms_rates_batch($1::jsonb) r", [JSON.stringify({ organizationId: A.org, propertyId: A.prop, value: { ratePlanId: A.plan, types }, ...over })]));

test("bulk prices: only with rates.write, only this property's", async () => {
  const version = async (d: string, type = A.type) => (await rate(d, type))?.version ?? 0;
  const before = await rate(day(3));
  expect(await batch(ana, [
    { id: A.type, nights: [[day(3), 260000, await version(day(3))], [day(40), 260000, await version(day(40))]] },
    { id: A.type2, nights: [[day(40), 180000, await version(day(40), A.type2)]] },
  ])).toEqual({ applied: 3 });
  // Only the price changed: its restrictions stay.
  expect(await rate(day(3))).toEqual({ ...before, amount: 260000, version: before.version + 1 });
  expect(await rate(day(40), A.type2)).toMatchObject({ amount: 180000, min: 1, closed: false });
  await expect(batch(caro, [{ id: A.type, nights: [[day(41), 260000, 0]] }])).rejects.toThrow(/permission|FORBIDDEN/i);
  await expect(batch(beto, [{ id: A.type, nights: [[day(41), 260000, 0]] }])).rejects.toThrow(/permission|FORBIDDEN/i);
  await expect(batch(ana, [{ id: B.type, nights: [[day(41), 260000, 0]] }])).rejects.toThrow(/NOT_FOUND/);
  await expect(as(null, () => call("select public.pms_rates_batch('{}'::jsonb) r"), "anon")).rejects.toThrow(/permission denied/);
});

test("bulk prices: one stale or invalid night and none is written", async () => {
  await expect(batch(ana, [{ id: A.type, nights: [[day(50), 270000, 0], [day(3), 270000, 0]] }])).rejects.toThrow(/VERSION_CONFLICT/);
  expect(await rate(day(50))).toBeFalsy();
  for (const nights of [[[day(-1), 270000, 0]], [[day(50), 0, 0]], [["x", 270000, 0]], [[day(50), 270000]], [[day(50), 270000, 0], [day(50), 280000, 0]], [], "x", [[day(800), 270000, 0]]])
    await expect(batch(ana, [{ id: A.type, nights }])).rejects.toThrow(/VALIDATION/);
  await expect(batch(ana, "x")).rejects.toThrow(/VALIDATION/);
  expect(await rate(day(50))).toBeFalsy();
});

test("bulk prices: a long range in one go", async () => {
  const nights = Array.from({ length: 700 }, (_, i) => [day(i + 20), 300000, null as number | null]);
  for (const n of nights) n[2] = (await rate(n[0] as string))?.version ?? 0;
  expect(await batch(ana, [{ id: A.type, nights }])).toEqual({ applied: 700 });
  expect((await rate(day(719))).amount).toBe(300000);
}, 60000);

test("deleting a room type takes its limits with it", async () => {
  await pricing(ana, "rules.save", { inventoryTypeId: A.type2, floorMinor: 100000 });
  expect(await call(`select count(*)::int r from pms_private.pricing_rules where inventory_type_id='${A.type2}'`)).toBe(1);
  await db.exec(`delete from public.rate_day where inventory_type_id='${A.type2}'; delete from public.inventory_types where id='${A.type2}'`);
  expect(await call(`select count(*)::int r from pms_private.pricing_rules where inventory_type_id='${A.type2}'`)).toBe(0);
});

test("high season's dates: looked up once a year from September 1, and a failure never erases them", async () => {
  const due = (at: string) => server("select public.pms_service_seasons_due(false,$1) r", [at]);
  const save = (entry: object) => server("select public.pms_service_seasons_save($1::jsonb) r", [JSON.stringify(entry)]);
  for (const fn of ["pms_service_seasons_due()", "pms_service_seasons()", "pms_service_seasons_save('{}')"])
    await expect(as(ana, () => call(`select public.${fn} r`)), fn).rejects.toThrow(/permission denied/);
  expect((await due("2027-08-31T12:00:00Z")).cycle).toBe(2026);
  await save({ cycle: 2027, data: null, source: "sep", detail: "La SEP aún no publica ese ciclo" });
  await db.exec("update pms_private.school_years set next_at='2027-09-04T12:00:00Z' where cycle=2027");
  expect(await due("2027-09-02T12:00:00Z")).toBeNull();
  expect(await due("2027-09-05T12:00:00Z")).toEqual({ cycle: 2027, known: false, attempts: 1 });
  await save({ cycle: 2027, data: { cycle: 2027 }, source: "sep" });
  await save({ cycle: 2027, data: null, source: "sep", detail: "HTTP 500" });
  expect(await server("select public.pms_service_seasons() r")).toEqual([{ cycle: 2027 }]);
  expect(await due("2027-12-01T12:00:00Z")).toBeNull();
  expect((await due("2028-09-01T12:00:00Z")).cycle).toBe(2028);
});
