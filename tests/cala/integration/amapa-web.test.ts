import { beforeAll, afterAll, test, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

// The real database of casaamapa.com: the old Prisma tables live in public
// before CALA is installed. This reproduces it, runs every migration and the
// installation, then books through the website exactly as the server does.
let db: PGlite;
const owner = "20000000-0000-0000-0000-0000000000aa";
const day = (offset: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
async function one<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await db.query<T>(sql, params)).rows[0];
}
async function value<T = unknown>(sql: string, params: unknown[] = []) {
  const row = await one<Record<string, T>>(sql, params);
  return Object.values(row)[0] as T;
}
async function service() {
  await db.exec(`reset role;select set_config('request.jwt.claim.sub','',false);set role service_role;`);
}
async function as(user: string) {
  await db.exec(`reset role;select set_config('request.jwt.claim.sub','${user}',false);set role authenticated;`);
}
const hold = (listing: string, arrival: string, departure: string, people = 2) =>
  value<{ reservationId: string; amountMinor: number }>(
    "select public.amapa_web_hold($1,$2::date,$3::date,$4,$5::jsonb,30)",
    [listing, arrival, departure, people, JSON.stringify({ name: "Lucía Pérez Gómez", email: "Lucia@Example.test", phone: "+52 3221234567" })],
  );

beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',email_confirmed_at timestamptz,last_sign_in_at timestamptz,created_at timestamptz default now());create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;grant usage on schema auth to authenticated;grant execute on function auth.uid(),auth.jwt() to authenticated;`,
  );
  // prisma/migrations of the old website, reduced to the columns that matter.
  await db.exec(`
    create table public.units(id text primary key,name text not null,price integer not null,add_stripe_commission boolean not null default false,is_whole_house boolean not null default false,ical_urls text[] not null default '{}',created_at timestamptz default now(),updated_at timestamptz default now());
    create table public.daily_prices(id uuid primary key default gen_random_uuid(),apartment_id text not null references public.units(id),date date not null,price integer not null,unique(apartment_id,date));
    create table public.bookings(id uuid primary key default gen_random_uuid(),apartment_id text not null references public.units(id),check_in date not null,check_out date not null,status text not null default 'pending',stripe_payment_intent_id text unique,guest_name text not null,guest_email text not null,guest_phone text not null,guests integer not null default 2,is_manual boolean not null default false,id_photo_url text,deposit_percentage integer,total_price double precision,payment_brand text,payment_last4 text,payment_amount_cents integer,amount_paid_cents integer not null default 0,currency text not null default 'mxn',expires_at timestamptz,paid_at timestamptz,payment_failure_reason text,confirmation_email_sent_at timestamptz,admin_notification_sent_at timestamptz,notification_error text,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
    create table public.settings(id uuid primary key default gen_random_uuid(),key text unique not null default 'default',deposit_percentage integer not null default 50,is_full_payment boolean not null default false,admin_email text,updated_at timestamptz default now());
    create table public.blocked_dates(id uuid primary key default gen_random_uuid(),apartment_id text not null references public.units(id),start_date date not null,end_date date not null,reason text,is_ota_block boolean not null default false,ota_source text,external_uid text,created_at timestamptz default now());
    create table public.admin_users(id uuid primary key default gen_random_uuid(),username text unique not null,password text not null);
    create table public._prisma_migrations(id text primary key);
    insert into public.units values
      ('tierra','Tierra',4000,false,false,'{https://www.airbnb.mx/calendar/ical/1.ics,https://admin.booking.com/hotel/ical/2.ics}'),
      ('aire','Aire',2000,true,false,'{}'),('agua','Agua',2000,false,false,'{}'),('amapa','Amapa',11000,false,true,'{}');
    insert into public.daily_prices(apartment_id,date,price) values('aire','${day(40)}',3000);
    insert into public.settings(admin_email) values('Reservas@CasaAmapa.test');
    insert into public.bookings(apartment_id,check_in,check_out,status,stripe_payment_intent_id,guest_name,guest_email,guest_phone,guests,total_price,payment_amount_cents,amount_paid_cents,payment_brand,payment_last4,paid_at)
      values('tierra','${day(10)}','${day(13)}','confirmed','pi_old1','Ana Ruiz','ana@example.test','+52 3221112233',3,12000,1200000,1200000,'visa','4242',now()),
            ('agua','${day(20)}','${day(22)}','expired','pi_old2','Nadie','x@example.test','+52 3220000000',2,4000,400000,0,null,null,null);
    insert into public.bookings(apartment_id,check_in,check_out,status,guest_name,guest_email,guest_phone,guests,is_manual,total_price,deposit_percentage,amount_paid_cents)
      values('amapa','${day(30)}','${day(33)}','confirmed','Familia Soto','soto@example.test','322 555','6',true,33000,50,1650000);
    insert into public.blocked_dates(apartment_id,start_date,end_date,reason,is_ota_block) values('aire','${day(5)}','${day(6)}','Pintura',false),('tierra','${day(50)}','${day(52)}','Airbnb',true);
  `);
  for (const name of readdirSync("supabase/migrations").filter((x) => x.endsWith(".sql")).sort())
    await db.exec(readFileSync("supabase/migrations/" + name, "utf8"));
  await db.exec(`insert into auth.users(id,email) values('${owner}','duena@casaamapa.test');`);
}, 120000);
afterAll(async () => {
  await db?.close();
});

test("the old Prisma tables move aside, untouched", async () => {
  expect(await value("select count(*)::int from amapa_legacy.bookings")).toBe(3);
  expect(await value("select count(*)::int from amapa_legacy.units")).toBe(4);
  expect(await value("select to_regclass('public.bookings') is null")).toBe(true);
  // public.units is CALA's now.
  expect(await value("select count(*)::int from information_schema.columns where table_schema='public' and table_name='units' and column_name='organization_id'")).toBe(1);
});

test("installation creates Casa Amapa and imports the old data once", async () => {
  await service();
  const first = await value<{ created: boolean; imported: Record<string, unknown> }>("select public.amapa_web_bootstrap($1::uuid,'dueño@casaamapa.test')", [owner]);
  expect(first.created).toBe(true);
  expect(first.imported).toMatchObject({ reservations: 2, prices: 1, blocks: 1, calendarLinks: 2 });
  const again = await value<{ created: boolean }>("select public.amapa_web_bootstrap($1::uuid)", [owner]);
  expect(again.created).toBe(false);
  await db.exec("reset role");
  expect(await value("select count(*)::int from public.organizations")).toBe(1);
  expect(await value("select count(*)::int from public.organization_subscriptions")).toBe(0);
  // The whole house is the parent of the three apartments.
  expect(await value("select count(*)::int from public.units where parent_unit_id is not null")).toBe(3);
  expect(await value("select admin_email from amapa_web.installation")).toBe("reservas@casaamapa.test");
  expect(await value("select count(*)::int from public.notifications")).toBe(0);
  // The paid web booking keeps its PaymentIntent, its payment and does not send e-mails again.
  const old = await one<{ status: string; paid: string; imported: boolean; sent: boolean }>(`select r.status, (select sum(amount_minor) from public.payments p where p.reservation_id=r.id)::text paid, c.imported, c.confirmation_sent_at is not null sent
    from amapa_web.checkouts c join public.reservations r on r.id=c.reservation_id where c.payment_intent_id='pi_old1'`);
  expect(old).toEqual({ status: "confirmed", paid: "1200000", imported: true, sent: true });
  expect(await value("select count(*)::int from public.reservations where notes like '%Anticipo acordado: 50%%'")).toBe(1);
});

test("catalog and availability follow CALA, with the house and apartments blocking each other", async () => {
  await service();
  const catalog = await value<{ id: string; price: number; addStripeCommission: boolean; dailyPrices: { date: string; price: number }[] }[]>("select public.amapa_web_catalog()");
  expect(catalog.map((u) => u.id)).toEqual(["agua", "aire", "tierra", "amapa"]);
  const aire = catalog.find((u) => u.id === "aire")!;
  expect(aire).toMatchObject({ price: 2000, addStripeCommission: true });
  expect(aire.dailyPrices).toEqual([{ date: `${day(40)}T12:00:00`, price: 3000 }]);
  const house = await value<{ checkIn: string; checkOut: string }[]>("select public.amapa_web_unavailable('amapa')");
  // Tierra's stay and Aire's painting close the whole house too.
  expect(house).toEqual(expect.arrayContaining([{ checkIn: day(10), checkOut: day(13) }, { checkIn: day(5), checkOut: day(7) }]));
  const agua = await value<{ checkIn: string }[]>("select public.amapa_web_unavailable('agua')");
  expect(agua.map((x) => x.checkIn)).toEqual([day(30)]);
});

test("a website checkout holds the dates, confirms on payment and announces itself only then", async () => {
  await service();
  const checkout = await hold("aire", day(40), day(42));
  // 3000 and 2000 a night plus 5%, rounded per night to whole pesos.
  expect(checkout.amountMinor).toBe((3150 + 2100) * 100);
  await expect(hold("amapa", day(41), day(43), 4)).rejects.toThrow(/UNIT_CONFLICT|NO_AVAILABILITY/);
  await expect(hold("aire", day(44), day(46), 3)).rejects.toThrow(/INVALID_OCCUPANCY/);
  await db.query("select public.amapa_web_attach_intent($1,'pi_new1')", [checkout.reservationId]);
  await db.exec("reset role");
  expect(await value("select count(*)::int from public.notifications")).toBe(0);
  const guest = await one("select g.first_name, g.last_name, g.email, g.phone_e164 from public.guests g join public.reservations r on r.guest_id=g.id where r.id=$1", [checkout.reservationId]);
  expect(guest).toEqual({ first_name: "Lucía", last_name: "Pérez Gómez", email: "lucia@example.test", phone_e164: "+523221234567" });

  await service();
  // Out-of-order events never undo a payment.
  await db.query("select public.amapa_web_apply_intent('pi_new1',null,'succeeded',$1,'mxn','visa','4242',null)", [checkout.amountMinor]);
  const late = await value<{ status: string }>("select public.amapa_web_apply_intent('pi_new1',null,'processing',0,'mxn')");
  expect(late.status).toBe("confirmed");
  await db.exec("reset role");
  expect(await value("select status from public.reservations where id=$1", [checkout.reservationId])).toBe("confirmed");
  expect(await value("select count(*)::int from public.payments where provider_payment_id='pi_new1' and concept='prepayment'")).toBe(1);
  expect(await value("select count(*)::int from public.notifications where kind in ('reservation.created','payment.received')")).toBeGreaterThanOrEqual(2);
  expect(await value("select sum(total_minor)::int from public.folio_items i join public.folios f on f.id=i.folio_id where f.reservation_id=$1", [checkout.reservationId])).toBe(checkout.amountMinor);
  await service();
  expect(await value("select array_agg(x)::text from public.amapa_web_unnotified(10) x")).toBe(`{${checkout.reservationId}}`);
});

test("an abandoned checkout is released silently; a late payment takes the dates back if still free", async () => {
  await service();
  const checkout = await hold("agua", day(60), day(62));
  await db.query("select public.amapa_web_attach_intent($1,'pi_new2')", [checkout.reservationId]);
  await db.exec(`reset role;update amapa_web.checkouts set expires_at=now()-interval '1 minute' where payment_intent_id='pi_new2'`);
  await service();
  expect(await value("select count(*)::int from public.amapa_web_due_checkouts(10)")).toBe(1);
  await db.query("select public.amapa_web_expire($1,'Checkout vencido')", [checkout.reservationId]);
  await db.exec("reset role");
  expect(await value("select status from public.reservations where id=$1", [checkout.reservationId])).toBe("cancelled");
  expect(await value("select count(*)::int from public.notifications where kind='reservation.cancelled'")).toBe(0);
  await service();
  const back = await value<{ status: string }>("select public.amapa_web_apply_intent('pi_new2',null,'succeeded',$1,'mxn')", [checkout.amountMinor]);
  expect(back.status).toBe("confirmed");

  // Once someone else took the dates, the payment is kept and flagged for review.
  const lost = await hold("tierra", day(70), day(72));
  await db.query("select public.amapa_web_attach_intent($1,'pi_new3')", [lost.reservationId]);
  await db.query("select public.amapa_web_expire($1,'Checkout vencido')", [lost.reservationId]);
  await hold("amapa", day(70), day(71), 4);
  const review = await value<{ status: string }>("select public.amapa_web_apply_intent('pi_new3',null,'succeeded',$1,'mxn')", [lost.amountMinor]);
  expect(review.status).toBe("attention_required");
  await db.exec("reset role");
  expect(await value("select count(*)::int from public.payments where provider_payment_id='pi_new3'")).toBe(1);
  expect(await value("select notes like '%Revisar pago web%' from public.reservations where id=$1", [lost.reservationId])).toBe(true);
});

test("the old iCal URL keeps answering, without echoing OTA imports", async () => {
  await service();
  const feed = await value<{ name: string; events: { arrival: string; exportable: boolean }[] }>("select public.amapa_web_calendar('tierra')");
  expect(feed.name).toBe("Tierra");
  expect(feed.events.some((e) => e.arrival === day(10) && e.exportable)).toBe(true);
});

test("the owner works in CALA with no subscription and nobody else reaches the website functions", async () => {
  await as(owner);
  const org = await value<string>("select organization_id::text from public.organization_members limit 1");
  const sync = await value<{ rows?: unknown }>("select public.pms_sync($1::uuid,null,null)", [org]);
  expect(sync).toBeTruthy();
  await expect(db.query("select public.amapa_web_catalog()")).rejects.toThrow(/permission denied/);
  await expect(db.query("select * from amapa_web.checkouts")).rejects.toThrow(/permission denied/);
  await db.exec("reset role;set role anon");
  await expect(db.query("select public.amapa_web_hold('aire','2030-01-01','2030-01-02',2,'{}'::jsonb,30)")).rejects.toThrow(/permission denied/);
  await expect(db.query("select * from amapa_legacy.bookings")).rejects.toThrow(/permission denied/);
  await db.exec("reset role");
});
