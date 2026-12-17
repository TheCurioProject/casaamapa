import { beforeAll, afterAll, beforeEach, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

let db: PGlite;
const org = "10000000-0000-0000-0000-000000000001", user = "20000000-0000-0000-0000-000000000001",
  cleaner = "20000000-0000-0000-0000-000000000002", prop = "30000000-0000-0000-0000-000000000001",
  type = "40000000-0000-0000-0000-000000000001", room = "50000000-0000-0000-0000-000000000001",
  house = "50000000-0000-0000-0000-000000000002", child = "50000000-0000-0000-0000-000000000003";
let link = "";
const root = () => db.exec("reset role");
const as = (id: string) => db.exec(`reset role;select set_config('request.jwt.claim.sub','${id}',false);set role authenticated`);
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const one = async <T>(sql: string, args: unknown[] = []) => (await db.query<{ r: T }>(sql, args)).rows[0].r;
const connector = (command: object) =>
  one<Record<string, string>>("select public.pms_connector($1::jsonb) r", [JSON.stringify({ organizationId: org, propertyId: prop, ...command })]);
const mark = (from: number, to: number) => ({ uid: `m${from}-${to}@airbnb.com`, arrival: day(from), departure: day(to), closed: true });
const stay = (uid: string, from: number, to: number) => ({ uid, arrival: day(from), departure: day(to), confirmed: true });
const apply = async (events: object[], id = link) => {
  await root();
  return one<Record<string, unknown>>("select public.pms_service_calendar_apply($1,$2::jsonb,null) r", [id, JSON.stringify(events)]);
};
const active = async (unit = room) =>
  (await db.query<{ s: string; e: string; reason: string }>(
    "select start_date::text s,end_date::text e,reason from public.inventory_blocks where unit_id=$1 and status='active' order by 1,2", [unit],
  )).rows.map((b) => [b.s, b.e]);
const connect = async (unitId: string) => {
  await as(user);
  const { id } = await connector({ type: "calendar.link", unitId, provider: "airbnb", url: `https://www.airbnb.com/calendar/ical/${unitId}.ics?s=x` });
  await root();
  return id;
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;grant usage on schema public to service_role;`,
  );
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  await db.exec(
    `insert into auth.users(id) values('${user}'),('${cleaner}');insert into public.organizations(id,name) values('${org}','A');
     insert into public.organization_members(organization_id,user_id,role_id,all_properties) values('${org}','${user}',(select id from public.roles where key='owner'),true),('${org}','${cleaner}',(select id from public.roles where key='housekeeping'),true);
     insert into public.properties(id,organization_id,name,concept,timezone) values('${prop}','${org}','Hotel A','hotel','UTC');insert into public.property_settings(organization_id,property_id) values('${org}','${prop}');
     insert into public.inventory_types(id,organization_id,property_id,name,sell_mode,max_occupancy,base_rate_minor) values('${type}','${org}','${prop}','Suite','unit',2,100000);
     insert into public.units(id,organization_id,property_id,inventory_type_id,name,parent_unit_id) values('${room}','${org}','${prop}','${type}','Kai',null),('${house}','${org}','${prop}','${type}','Casa',null),('${child}','${org}','${prop}','${type}','Cuarto','${house}');`,
  );
}, 90000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await root();
  await db.exec("delete from public.ical_events;delete from public.inventory_blocks;delete from public.calendar_links;delete from public.ical_feeds");
  link = await connect(room);
});

test("a feed with only «Not available» marks closes the room", async () => {
  const r = await apply([mark(2, 5), mark(7, 10), mark(10, 13), mark(365, 366)]);
  expect(r).toMatchObject({ ok: true, active: 3, closed: 3, ignored: 1, created: 3 });
  expect(await active()).toEqual([[day(2), day(5)], [day(7), day(10)], [day(10), day(13)]]);
  // Reading it again changes nothing, also when the channel renames the marks.
  expect(await apply([mark(2, 5), { ...mark(7, 10), uid: "new" }, mark(10, 13)])).toMatchObject({ created: 0, updated: 0, released: 0, closed: 3 });
  // Moved and reopened dates follow.
  expect(await apply([mark(2, 6), mark(7, 10)])).toMatchObject({ created: 0, updated: 1, released: 1 });
  expect(await active()).toEqual([[day(2), day(6)], [day(7), day(10)]]);
});

test("marks never repeat dates CALA already has", async () => {
  await db.query("insert into public.inventory_blocks(organization_id,property_id,unit_id,start_date,end_date,reason) values($1,$2,$3,$4,$5,'Mantenimiento')", [org, prop, room, day(4), day(6)]);
  expect(await apply([stay("a@airbnb.com", 10, 12), mark(2, 8), mark(9, 12)])).toMatchObject({ active: 4, closed: 3, conflicts: [] });
  expect(await active()).toEqual([[day(2), day(4)], [day(4), day(6)], [day(6), day(8)], [day(9), day(10)], [day(10), day(12)]]);
  await apply([stay("a@airbnb.com", 10, 12), mark(4, 6)]);
  expect(await active()).toEqual([[day(4), day(6)], [day(10), day(12)]]);
});

test("marks are not exported to any channel, bookings are", async () => {
  await apply([stay("a@airbnb.com", 10, 12), mark(2, 5)]);
  await as(user);
  const { token } = await connector({ type: "calendar.export", unitId: room, provider: "booking" });
  const feed = await one<{ events: { arrival: string; exportable: boolean }[] }>("select public.pms_public_calendar($1) r", [token]);
  expect(feed.events.map((e) => [e.arrival, e.exportable]).sort()).toEqual([[day(2), false], [day(10), true]].sort());
});

test("a house with rooms ignores marks; its room takes them", async () => {
  const whole = await connect(house), single = await connect(child);
  expect(await apply([mark(2, 5)], whole)).toMatchObject({ closed: 0, ignored: 1, active: 0 });
  expect(await active(house)).toEqual([]);
  expect(await apply([mark(2, 5)], single)).toMatchObject({ closed: 1 });
});

test("the host can turn marks off, or release one by hand", async () => {
  const events = [stay("a@airbnb.com", 10, 12), mark(2, 5)];
  await apply(events);
  await db.exec(`update public.inventory_blocks set status='released' where start_date='${day(2)}'`);
  expect(await apply(events)).toMatchObject({ closed: 0, active: 1 });
  expect(await active()).toEqual([[day(10), day(12)]]);
  expect(await apply([events[0], mark(2, 7)])).toMatchObject({ closed: 1 });
  const toggle = (on: boolean) => db.query("select public.pms_calendar_closed_dates($1,$2,$3,$4)", [org, prop, link, on]);
  await as(cleaner);
  await expect(toggle(false)).rejects.toThrow(/FORBIDDEN/);
  await as(user);
  await toggle(false);
  await root();
  expect(await active()).toEqual([[day(10), day(12)]]);
  expect(await apply(events)).toMatchObject({ closed: 0, ignored: 1 });
  await as(user);
  await toggle(true);
  expect(await apply(events)).toMatchObject({ closed: 1 });
});

test("an empty feed is confirmed for 30 minutes before opening the dates", async () => {
  await apply([stay("a@airbnb.com", 3, 5), stay("b@airbnb.com", 8, 9)]);
  const commit = async (events: object[]) => {
    const claimedAt = await one<string>("update public.calendar_links set claimed_at=now() where id=$1 returning claimed_at::text r", [link]);
    return one<Record<string, unknown>>("select public.pms_service_calendar_commit($1::jsonb) r", [JSON.stringify({ id: link, claimedAt, hash: "h", events })]);
  };
  expect(await commit([])).toMatchObject({ ok: true, held: true, active: 2 });
  expect(await one("select content_hash r from public.calendar_links where id=$1", [link])).toBeNull();
  expect(await active()).toHaveLength(2);
  await db.exec("update public.calendar_links set empty_since=now()-interval '31 minutes'");
  expect(await commit([])).toMatchObject({ ok: true, released: 2 });
  expect(await active()).toEqual([]);
});

test("finished stays remain in the calendar, cancelled ones do not", async () => {
  await apply([stay("a@airbnb.com", 3, 5), stay("b@airbnb.com", 8, 9)]);
  await db.exec(`update public.inventory_blocks set start_date='${day(-3)}',end_date='${day(-1)}' where start_date='${day(3)}'`);
  expect(await apply([stay("c@airbnb.com", 20, 21)])).toMatchObject({ released: 1, created: 1, active: 1 });
  expect(await active()).toEqual([[day(-3), day(-1)], [day(20), day(21)]]);
});

test("a stay in progress keeps its first night when the channel trims the mark", async () => {
  await apply([mark(1, 5)]);
  await db.exec(`update public.inventory_blocks set start_date='${day(-2)}'`);
  await apply([mark(0, 5)]);
  expect(await active()).toEqual([[day(-2), day(5)]]);
});

test("a stay that becomes a mark never leaves its dates open", async () => {
  await apply([stay("a@airbnb.com", 2, 5)]);
  expect(await apply([mark(2, 5)])).toMatchObject({ created: 1, released: 1, closed: 1 });
  expect(await active()).toEqual([[day(2), day(5)]]);
});
