import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

/** supabase/first-organization.sql must leave a brand-new project usable. */
let db: PGlite;
const owner = "20000000-0000-0000-0000-0000000000aa";
beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated;grant execute on function auth.uid(),auth.jwt() to authenticated;`,
  );
  for (const name of readdirSync("supabase/migrations")
    .filter((x) => x.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
}, 60000);
afterAll(async () => {
  await db?.close();
});

test("first organization: empty org + property the first sign-up can operate", async () => {
  const ids = (
    await db.query<{
      CALA_ORGANIZATION_ID: string;
      CALA_DEFAULT_PROPERTY_ID: string;
    }>(readFileSync("supabase/first-organization.sql", "utf8"))
  ).rows[0];
  const org = ids.CALA_ORGANIZATION_ID;
  const prop = ids.CALA_DEFAULT_PROPERTY_ID;
  expect(org).toMatch(/^[0-9a-f-]{36}$/);
  expect(prop).toMatch(/^[0-9a-f-]{36}$/);
  // Sign-up stays open: nobody belongs to the organization yet.
  expect(
    (await db.query<{ n: number }>("select count(*)::int n from public.organization_members where organization_id=$1", [org])).rows[0].n,
  ).toBe(0);
  // What /api/cala/session "signup_verify" does for the first person.
  await db.query("insert into auth.users values($1)", [owner]);
  await db.query(
    "insert into public.organization_members(organization_id,user_id,role_id,status) values($1,$2,(select id from public.roles where key='owner' and organization_id is null),'active')",
    [org, owner],
  );
  const refs = (
    await db.query<{ type: string; unit: string; plan: string }>(
      "select t.id type,u.id unit,r.id plan from public.inventory_types t join public.units u on u.inventory_type_id=t.id join public.rate_plans r on r.property_id=t.property_id where t.property_id=$1",
      [prop],
    )
  ).rows;
  expect(refs).toHaveLength(1);
  const guest = (
    await db.query<{ id: string }>(
      "insert into public.guests(organization_id,first_name,last_name) values($1,'Ficticia','Prueba') returning id",
      [org],
    )
  ).rows[0].id;
  await db.exec(
    `select set_config('request.jwt.claim.sub','${owner}',false);set role authenticated;`,
  );
  // The owner sees the property through RLS and can book its unit.
  expect(
    (await db.query<{ name: string }>("select name from public.properties")).rows,
  ).toEqual([{ name: "Mi alojamiento" }]);
  const dates = (
    await db.query<{ arrival: string; departure: string }>(
      "select (current_date+30)::text arrival,(current_date+32)::text departure",
    )
  ).rows[0];
  const response = (
    await db.query<{ response: { id: string } }>(
      "select public.pms_command($1::jsonb,$2) response",
      [
        JSON.stringify({
          type: "reservation.save",
          organizationId: org,
          propertyId: prop,
          guestId: guest,
          inventoryTypeId: refs[0].type,
          unitId: refs[0].unit,
          ratePlanId: refs[0].plan,
          arrival: dates.arrival,
          departure: dates.departure,
          adults: 2,
          children: 0,
          status: "confirmed",
        }),
        "first-org-booking",
      ],
    )
  ).rows[0].response;
  expect(response.id).toMatch(/^[0-9a-f-]{36}$/);
  await db.exec("reset role;");
});
