-- Casa Amapa runs CALA as its own, single installation, and its public website
-- (casaamapa.com) books directly into CALA.
--
-- 1. Single installation: no subscription, no plan limits, no public sign-up.
-- 2. amapa_web: which CALA unit each page of the website sells, the Stripe
--    checkouts of the website and the Stripe events already processed.
-- 3. public.amapa_web_*: what the website server calls (service role only).
-- 4. public.amapa_web_bootstrap: creates the workspace "Casa Amapa" and imports
--    the old website data (schema amapa_legacy, see 20260901000000).

-- ── 1. Single installation ──────────────────────────────────────────────────
-- Without a row in organization_subscriptions CALA already treats a workspace
-- as active and unlimited; these make it independent of that row.
create or replace function pms_private.subscription_writable(org uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select o.status='active' from public.organizations o where o.id=org), true)
$$;
create or replace function pms_private.plan_allows(org uuid, feature text) returns boolean
language sql stable security definer set search_path='' as $$ select true $$;
create or replace function pms_private.plan_limits(org uuid)
returns table(max_properties integer, max_units_per_property integer, max_units integer)
language sql stable security definer set search_path='' as $$
 select null::integer, null::integer, null::integer where false
$$;
-- Nobody opens a new workspace: there is no sign-up page in this installation.
revoke execute on function public.pms_provision_workspace(uuid,text,text,text,integer,text) from service_role;

-- ── 2. Website tables ───────────────────────────────────────────────────────
create schema amapa_web;
revoke all on schema amapa_web from public, anon, authenticated;

create table amapa_web.installation(
 id boolean primary key default true check(id),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 property_id uuid not null unique references public.properties(id) on delete cascade,
 rate_plan_id uuid not null references public.rate_plans(id) on delete cascade,
 -- No foreign key: deleting a person is never blocked (see docs/cala/SEGURIDAD.md).
 owner_id uuid not null,
 admin_email text check(admin_email is null or admin_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
 created_at timestamptz not null default now()
);

-- One row per space the website sells (/departamentos/<slug>, the booking modal).
create table amapa_web.listings(
 slug text primary key check(slug ~ '^[a-z0-9-]{1,40}$'),
 organization_id uuid not null,
 property_id uuid not null,
 unit_id uuid not null unique,
 inventory_type_id uuid not null references public.inventory_types(id) on delete cascade,
 rate_plan_id uuid not null references public.rate_plans(id) on delete cascade,
 -- Website price surcharge in basis points (500 = the old "Stripe commission" 5%).
 card_fee_bps integer not null default 0 check(card_fee_bps between 0 and 2000),
 whole_house boolean not null default false,
 -- Secret of the CALA feed that answers the old URL /api/ical/export/<slug>,
 -- already given to Airbnb and Booking.
 feed_token text check(feed_token is null or feed_token ~ '^[a-f0-9]{64}$'),
 sort_order integer not null default 0,
 foreign key(organization_id, property_id, unit_id) references public.units(organization_id, property_id, id) on delete cascade
);

-- A website checkout: the pending reservation that holds the dates while the
-- guest pays with Stripe.
create table amapa_web.checkouts(
 reservation_id uuid primary key references public.reservations(id) on delete cascade,
 listing text not null,
 payment_intent_id text unique,
 amount_minor bigint not null check(amount_minor > 0),
 currency char(3) not null default 'MXN',
 status text not null default 'pending'
  check(status in ('pending','processing','confirmed','attention_required','payment_failed','expired')),
 expires_at timestamptz,
 amount_received_minor bigint not null default 0,
 paid_at timestamptz,
 card_brand text,
 card_last4 text check(card_last4 is null or card_last4 ~ '^[0-9]{4}$'),
 failure_reason text,
 confirmation_sent_at timestamptz,
 admin_notified_at timestamptz,
 notification_error text,
 imported boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index amapa_checkouts_due on amapa_web.checkouts(status, expires_at);

create table amapa_web.stripe_events(
 id text primary key,
 type text not null,
 payment_intent_id text,
 reservation_id uuid,
 error text,
 received_at timestamptz not null default now(),
 processed_at timestamptz
);

alter table amapa_web.installation enable row level security;
alter table amapa_web.listings enable row level security;
alter table amapa_web.checkouts enable row level security;
alter table amapa_web.stripe_events enable row level security;
revoke all on all tables in schema amapa_web from public, anon, authenticated;

-- ── 3. What the website calls ───────────────────────────────────────────────
create function amapa_web.listing(listing_slug text) returns amapa_web.listings
language plpgsql stable security definer set search_path='' as $$
declare l amapa_web.listings;
begin
 select * into l from amapa_web.listings x where x.slug = lower(trim(listing_slug));
 if not found or not exists(
  select 1 from public.units u join public.inventory_types t on t.id = u.inventory_type_id
  join public.properties p on p.id = u.property_id
  where u.id = l.unit_id and u.active and t.active and p.status = 'active')
 then raise exception 'LISTING_NOT_FOUND'; end if;
 return l;
end $$;

create function amapa_web.local_today(prop uuid) returns date
language sql stable security definer set search_path='' as $$
 select (now() at time zone p.timezone)::date from public.properties p where p.id = prop
$$;

-- Price of one night in centavos, without the website surcharge.
create function amapa_web.night_minor(l amapa_web.listings, stay date) returns bigint
language sql stable security definer set search_path='' as $$
 select coalesce(
  (select d.amount_minor from public.rate_day d where d.rate_plan_id = l.rate_plan_id
    and d.inventory_type_id = l.inventory_type_id and d.stay_date = stay
    and d.occupancy_key = 'base' and d.amount_minor > 0),
  (select t.base_rate_minor from public.inventory_types t where t.id = l.inventory_type_id))
$$;

-- The surcharge is rounded per night to whole pesos, as the website always did.
create function amapa_web.with_fee(l amapa_web.listings, amount bigint) returns bigint
language sql immutable set search_path='' as $$
 select case when l.card_fee_bps = 0 then amount
  else round(amount::numeric * (10000 + l.card_fee_bps) / 10000 / 100) * 100 end::bigint
$$;

-- Everything the booking modal shows: spaces, base prices and nightly prices
-- (in pesos, without the surcharge; the page adds it, as before).
create function public.amapa_web_catalog() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i amapa_web.installation; today date;
begin
 select * into i from amapa_web.installation;
 if not found then raise exception 'AMAPA_NOT_INSTALLED'; end if;
 today := amapa_web.local_today(i.property_id);
 return coalesce((
  select jsonb_agg(jsonb_build_object(
   'id', l.slug,
   'name', u.name,
   'price', round(t.base_rate_minor / 100.0),
   'addStripeCommission', l.card_fee_bps > 0,
   'isWholeHouse', l.whole_house,
   'maxGuests', t.max_occupancy,
   'dailyPrices', coalesce((
    select jsonb_agg(jsonb_build_object('date', to_char(d.stay_date, 'YYYY-MM-DD') || 'T12:00:00', 'price', round(d.amount_minor / 100.0)) order by d.stay_date)
    from public.rate_day d where d.rate_plan_id = l.rate_plan_id and d.inventory_type_id = l.inventory_type_id
     and d.occupancy_key = 'base' and d.stay_date >= today and d.amount_minor > 0), '[]'::jsonb)
  ) order by t.base_rate_minor, l.sort_order, l.slug)
  from amapa_web.listings l join public.units u on u.id = l.unit_id join public.inventory_types t on t.id = l.inventory_type_id
  where u.active and t.active), '[]'::jsonb);
end $$;

-- Nights that cannot be sold for a space: [{checkIn, checkOut}] with checkOut
-- exclusive. Reservations of any related space (the whole house and its
-- apartments block each other), active blocks and closed rate days.
create function public.amapa_web_unavailable(listing text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare l amapa_web.listings; today date;
begin
 l := amapa_web.listing(listing);
 today := amapa_web.local_today(l.property_id);
 return coalesce((select jsonb_agg(jsonb_build_object('checkIn', x.a, 'checkOut', x.d) order by x.a) from (
  select ru.arrival_date a, ru.departure_date d
  from public.reservations r join public.reservation_units ru on ru.reservation_id = r.id
  where r.property_id = l.property_id and r.status in ('pending','confirmed','checked_in','checked_out')
   and ru.departure_date >= today
   and (ru.unit_id is not null and pms_private.units_conflict(l.unit_id, ru.unit_id)
    or ru.unit_id is null and ru.inventory_type_id = l.inventory_type_id)
  union all
  select b.start_date, b.end_date from public.inventory_blocks b
  where b.property_id = l.property_id and b.status = 'active' and b.end_date > today
   and pms_private.units_conflict(l.unit_id, b.unit_id)
  union all
  select d.stay_date, d.stay_date + 1 from public.rate_day d
  where d.rate_plan_id = l.rate_plan_id and d.inventory_type_id = l.inventory_type_id
   and d.occupancy_key = 'base' and d.closed and d.stay_date >= today
 ) x), '[]'::jsonb);
end $$;

-- Validates a stay and returns its price in centavos (surcharge included).
create function amapa_web.quote(l amapa_web.listings, arrival date, departure date, people integer)
returns table(subtotal_minor bigint, fee_minor bigint, tax_minor bigint, total_minor bigint)
language plpgsql stable security definer set search_path='' as $$
declare day date; rate public.rate_day; nights integer := departure - arrival; plain bigint := 0; charged bigint := 0; tax integer; maxp integer;
begin
 if arrival is null or departure is null or nights < 1 then raise exception 'INVALID_DATES'; end if;
 if nights > 90 then raise exception 'STAY_TOO_LONG'; end if;
 if arrival < amapa_web.local_today(l.property_id) then raise exception 'ARRIVAL_PAST'; end if;
 select t.max_occupancy into maxp from public.inventory_types t where t.id = l.inventory_type_id;
 if people is null or people < 1 or people > maxp then raise exception 'INVALID_OCCUPANCY'; end if;
 for day in select generate_series(arrival, departure - 1, interval '1 day')::date loop
  select * into rate from public.rate_day d where d.rate_plan_id = l.rate_plan_id
   and d.inventory_type_id = l.inventory_type_id and d.stay_date = day and d.occupancy_key = 'base';
  if found and (rate.closed or nights < rate.min_stay or nights > rate.max_stay or day = arrival and rate.cta)
  then raise exception 'RATE_RESTRICTION'; end if;
  plain := plain + amapa_web.night_minor(l, day);
  charged := charged + amapa_web.with_fee(l, amapa_web.night_minor(l, day));
 end loop;
 if exists(select 1 from public.rate_day d where d.rate_plan_id = l.rate_plan_id and d.inventory_type_id = l.inventory_type_id
  and d.stay_date = departure and d.occupancy_key = 'base' and d.ctd) then raise exception 'DEPARTURE_CLOSED'; end if;
 select s.tax_bps into tax from public.property_settings s where s.property_id = l.property_id;
 subtotal_minor := plain;
 fee_minor := charged - plain;
 tax_minor := round(charged::numeric * coalesce(tax, 0) / 10000)::bigint;
 total_minor := charged + tax_minor;
 return next;
end $$;

-- Holds the dates for a website guest: a pending CALA reservation (source
-- "website", not announced until it is paid) and its checkout.
create function public.amapa_web_hold(listing text, arrival date, departure date, people integer, guest jsonb, hold_minutes integer default 30)
returns jsonb language plpgsql security definer set search_path='' as $$
declare l amapa_web.listings; q record; rid uuid := gen_random_uuid(); gid uuid := gen_random_uuid(); fid uuid;
 full_name text := left(regexp_replace(trim(coalesce(guest->>'name', '')), '\s+', ' ', 'g'), 120);
 email text := lower(trim(coalesce(guest->>'email', '')));
 phone text := regexp_replace(coalesce(guest->>'phone', ''), '[^0-9+]', '', 'g');
 raw_phone text := left(trim(coalesce(guest->>'phone', '')), 40);
 g_first text; g_last text; code text;
begin
 if hold_minutes not between 5 and 120 then raise exception 'INVALID_HOLD'; end if;
 if length(full_name) < 2 then raise exception 'INVALID_GUEST_NAME'; end if;
 if email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(email) > 254 then raise exception 'INVALID_GUEST_EMAIL'; end if;
 if length(raw_phone) < 7 then raise exception 'INVALID_GUEST_PHONE'; end if;
 l := amapa_web.listing(listing);
 -- Same lock as every CALA write on this property.
 perform pg_advisory_xact_lock(hashtextextended(l.property_id::text, 0));
 select * into q from amapa_web.quote(l, arrival, departure, people);
 perform pms_private.assert_inventory(l.property_id, l.inventory_type_id, l.unit_id, arrival, departure, null, people);
 g_first := split_part(full_name, ' ', 1);
 g_last := trim(substr(full_name, length(g_first) + 1));
 code := 'WEB-' || upper(substr(replace(rid::text, '-', ''), 1, 8));
 insert into public.guests(id, organization_id, first_name, last_name, email, phone_e164, language, notes)
 values(gid, l.organization_id, g_first, g_last, email,
  case when phone ~ '^\+[1-9][0-9]{6,14}$' then phone end, 'es',
  case when phone ~ '^\+[1-9][0-9]{6,14}$' then '' else 'Teléfono: ' || raw_phone end);
 insert into public.reservations(id, organization_id, property_id, guest_id, confirmation_code, arrival_date, departure_date, adults, children, status, source, currency, total_minor, notes)
 values(rid, l.organization_id, l.property_id, gid, code, arrival, departure, people, 0, 'pending', 'website',
  (select p.currency from public.properties p where p.id = l.property_id), q.total_minor,
  'Reserva desde casaamapa.com: se confirma sola cuando Stripe recibe el pago.');
 insert into public.reservation_units(organization_id, property_id, reservation_id, inventory_type_id, unit_id, rate_plan_id, arrival_date, departure_date, guests_count)
 values(l.organization_id, l.property_id, rid, l.inventory_type_id, l.unit_id, l.rate_plan_id, arrival, departure, people);
 insert into public.folios(organization_id, property_id, reservation_id, currency)
 values(l.organization_id, l.property_id, rid, (select p.currency from public.properties p where p.id = l.property_id)) returning id into fid;
 insert into public.folio_items(organization_id, property_id, folio_id, type, description, unit_amount_minor, tax_minor, total_minor, service_date)
 values(l.organization_id, l.property_id, fid, 'room', 'Alojamiento', q.subtotal_minor, q.tax_minor, q.subtotal_minor + q.tax_minor, arrival);
 if q.fee_minor > 0 then
  insert into public.folio_items(organization_id, property_id, folio_id, type, description, unit_amount_minor, total_minor, service_date)
  values(l.organization_id, l.property_id, fid, 'extra', 'Cargo por pago con tarjeta (web)', q.fee_minor, q.fee_minor, arrival);
 end if;
 insert into amapa_web.checkouts(reservation_id, listing, amount_minor, currency, expires_at)
 values(rid, l.slug, q.total_minor, 'MXN', now() + make_interval(mins => hold_minutes));
 perform pms_private.recalculate(l.property_id, arrival, departure);
 insert into public.audit_logs(organization_id, property_id, actor_type, action, entity_type, entity_id, request_id)
 values(l.organization_id, l.property_id, 'system', 'website.checkout.hold', 'reservation', rid, 'web:' || rid);
 return jsonb_build_object('reservationId', rid, 'confirmationCode', code, 'amountMinor', q.total_minor,
  'totalPrice', round(q.total_minor / 100.0, 2), 'currency', 'mxn',
  'unitName', (select u.name from public.units u where u.id = l.unit_id));
end $$;

create function public.amapa_web_attach_intent(reservation uuid, intent text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if intent !~ '^pi_[A-Za-z0-9]+$' then raise exception 'INVALID_INTENT'; end if;
 update amapa_web.checkouts set payment_intent_id = intent, updated_at = now()
 where reservation_id = reservation and (payment_intent_id is null or payment_intent_id = intent);
 if not found then raise exception 'CHECKOUT_NOT_FOUND'; end if;
end $$;

-- A checkout that never got paid: its dates go back on sale.
create function amapa_web.release(c amapa_web.checkouts, new_status text, reason text) returns void
language plpgsql security definer set search_path='' as $$
declare r public.reservations;
begin
 select * into r from public.reservations where id = c.reservation_id for update;
 if r.status = 'pending' then
  update public.reservations set status = 'cancelled', cancelled_at = now(), version = version + 1 where id = r.id;
  perform pms_private.recalculate(r.property_id, r.arrival_date, r.departure_date);
  insert into public.audit_logs(organization_id, property_id, actor_type, action, entity_type, entity_id, request_id, after_json)
  values(r.organization_id, r.property_id, 'system', 'website.checkout.' || new_status, 'reservation', r.id, 'web:' || r.id || ':' || new_status, jsonb_build_object('reason', reason));
 end if;
 update amapa_web.checkouts set status = new_status, failure_reason = left(reason, 500), expires_at = null, updated_at = now()
 where reservation_id = c.reservation_id;
end $$;

-- Applies what Stripe says about a PaymentIntent. Stripe does not guarantee the
-- order of events: a late "processing" or "failed" never undoes a recorded payment.
create function public.amapa_web_apply_intent(intent text, reservation uuid, intent_status text, amount_received bigint,
 currency_code text, card_brand text default null, card_last4 text default null, failure text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c amapa_web.checkouts; r public.reservations; ru public.reservation_units; conflict text; problems text[] := '{}'; prop uuid;
begin
 select x.reservation_id, l.property_id into reservation, prop from amapa_web.checkouts x join amapa_web.listings l on l.slug = x.listing
 where x.payment_intent_id = intent or (reservation is not null and x.reservation_id = reservation)
 order by (x.payment_intent_id = intent) desc nulls last limit 1;
 if not found then raise exception 'CHECKOUT_NOT_FOUND'; end if;
 -- Same order as every CALA write: the property lock first, then the rows.
 perform pg_advisory_xact_lock(hashtextextended(prop::text, 0));
 select * into c from amapa_web.checkouts where reservation_id = reservation for update;
 if c.payment_intent_id is not null and c.payment_intent_id <> intent then raise exception 'INTENT_MISMATCH'; end if;
 select * into r from public.reservations where id = c.reservation_id for update;

 if c.status in ('confirmed','attention_required') and intent_status <> 'succeeded' then
  return jsonb_build_object('reservationId', c.reservation_id, 'status', c.status);
 end if;

 if intent_status = 'succeeded' then
  if c.status in ('confirmed','attention_required') then
   return jsonb_build_object('reservationId', c.reservation_id, 'status', c.status);
  end if;
  if upper(currency_code) <> c.currency then problems := problems || ('Moneda recibida ' || upper(currency_code)); end if;
  if amount_received < c.amount_minor then
   problems := problems || format('Se recibieron %s centavos de %s esperados', amount_received, c.amount_minor);
  end if;
  -- A checkout that expired before the payment arrived may have lost its dates.
  if r.status = 'cancelled' then
   select * into ru from public.reservation_units where reservation_id = r.id limit 1;
   begin
    perform pms_private.assert_inventory(r.property_id, ru.inventory_type_id, ru.unit_id, r.arrival_date, r.departure_date, r.id, ru.guests_count);
    update public.reservations set status = 'pending', cancelled_at = null, version = version + 1 where id = r.id;
    r.status := 'pending';
   exception when raise_exception then
    conflict := 'Pago recibido pero las fechas ya no están libres: resuélvelo antes de confirmar.';
    problems := problems || conflict;
   end;
  end if;
  insert into public.payments(organization_id, property_id, reservation_id, provider, provider_payment_id, amount_minor, currency, status, method_type, concept, note)
  values(r.organization_id, r.property_id, r.id, 'stripe', intent, amount_received, upper(currency_code), 'succeeded', 'card', 'prepayment',
   concat_ws(' ', 'Pago web con Stripe', nullif(upper(coalesce(card_brand, '')), ''), case when card_last4 is not null then '•••• ' || card_last4 end))
  on conflict(organization_id, provider, provider_payment_id) do nothing;
  if r.status = 'pending' and cardinality(problems) = 0 then
   update public.reservations set status = 'confirmed', version = version + 1 where id = r.id;
   insert into public.outbox_events(organization_id, property_id, type, entity_id) values(r.organization_id, r.property_id, 'reservation.created', r.id);
  elsif cardinality(problems) > 0 then
   update public.reservations set notes = concat_ws(E'\n', nullif(notes, ''), 'Revisar pago web: ' || array_to_string(problems, '; ')), version = version + 1 where id = r.id;
   perform pms_private.notify(r.organization_id, r.property_id, 'payment.received', 'Pago web por revisar',
    r.confirmation_code || ' · ' || array_to_string(problems, '; '), null, '/admin/reservas/?reservation=' || r.id,
    'reservation', r.id, 'web-review:' || r.id, 'reservation.write', null, null);
  end if;
  perform pms_private.recalculate(r.property_id, r.arrival_date, r.departure_date);
  update amapa_web.checkouts set payment_intent_id = intent,
   status = case when cardinality(problems) > 0 then 'attention_required' else 'confirmed' end,
   amount_received_minor = amount_received, paid_at = coalesce(paid_at, now()), expires_at = null,
   card_brand = amapa_web_apply_intent.card_brand, card_last4 = case when amapa_web_apply_intent.card_last4 ~ '^[0-9]{4}$' then amapa_web_apply_intent.card_last4 end,
   failure_reason = nullif(array_to_string(problems, '; '), ''), updated_at = now()
  where reservation_id = c.reservation_id;
 elsif intent_status = 'processing' then
  update amapa_web.checkouts set payment_intent_id = intent, status = 'processing', expires_at = null, failure_reason = null, updated_at = now()
  where reservation_id = c.reservation_id;
 elsif intent_status = 'canceled' then
  perform amapa_web.release(c, 'payment_failed', coalesce(failure, 'Stripe canceló el pago'));
 else
  -- A declined card can be retried on the same PaymentIntent: keep the hold.
  update amapa_web.checkouts set payment_intent_id = intent, failure_reason = left(failure, 500), updated_at = now()
  where reservation_id = c.reservation_id;
 end if;
 select * into c from amapa_web.checkouts where reservation_id = c.reservation_id;
 return jsonb_build_object('reservationId', c.reservation_id, 'status', c.status);
end $$;

-- Expires a checkout whose PaymentIntent the server already checked with Stripe.
create function public.amapa_web_expire(reservation uuid, reason text) returns void
language plpgsql security definer set search_path='' as $$
declare c amapa_web.checkouts; prop uuid;
begin
 select l.property_id into prop from amapa_web.checkouts x join amapa_web.listings l on l.slug = x.listing where x.reservation_id = reservation;
 if not found then raise exception 'CHECKOUT_NOT_FOUND'; end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text, 0));
 select * into c from amapa_web.checkouts where reservation_id = reservation for update;
 if c.status in ('pending','processing') then perform amapa_web.release(c, 'expired', reason); end if;
end $$;

-- Checkouts the reconciler must look at: past their hold, or still processing.
create function public.amapa_web_due_checkouts(max_items integer default 50)
returns table(reservation_id uuid, payment_intent_id text, status text)
language sql stable security definer set search_path='' as $$
 select c.reservation_id, c.payment_intent_id, c.status from amapa_web.checkouts c
 where c.status = 'processing' or c.status = 'pending' and c.expires_at <= now()
 order by c.created_at limit least(greatest(max_items, 1), 200)
$$;

-- What the confirmation e-mails need. Only for paid website checkouts.
create function public.amapa_web_checkout(reservation uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'reservationId', c.reservation_id, 'status', c.status, 'confirmationCode', r.confirmation_code,
  'unitName', u.name, 'checkIn', r.arrival_date, 'checkOut', r.departure_date, 'guests', r.adults + r.children,
  'guestName', trim(g.first_name || ' ' || g.last_name), 'guestEmail', g.email,
  'guestPhone', coalesce(g.phone_e164, nullif(regexp_replace(g.notes, '^Teléfono: ', ''), '')),
  'totalMinor', r.total_minor, 'amountMinor', c.amount_minor, 'amountReceivedMinor', c.amount_received_minor,
  'cardBrand', c.card_brand, 'cardLast4', c.card_last4,
  'confirmationSentAt', c.confirmation_sent_at, 'adminNotifiedAt', c.admin_notified_at,
  'adminEmail', (select i.admin_email from amapa_web.installation i))
 from amapa_web.checkouts c join public.reservations r on r.id = c.reservation_id
 join public.guests g on g.id = r.guest_id
 join amapa_web.listings l on l.slug = c.listing join public.units u on u.id = l.unit_id
 where c.reservation_id = reservation
$$;

create function public.amapa_web_unnotified(max_items integer default 50) returns setof uuid
language sql stable security definer set search_path='' as $$
 select c.reservation_id from amapa_web.checkouts c
 where c.status = 'confirmed' and not c.imported and (c.confirmation_sent_at is null or c.admin_notified_at is null)
 order by c.paid_at limit least(greatest(max_items, 1), 200)
$$;

create function public.amapa_web_mark_notified(reservation uuid, guest_sent boolean, admin_sent boolean, error_text text)
returns void language sql security definer set search_path='' as $$
 update amapa_web.checkouts set
  confirmation_sent_at = case when guest_sent then coalesce(confirmation_sent_at, now()) else confirmation_sent_at end,
  admin_notified_at = case when admin_sent then coalesce(admin_notified_at, now()) else admin_notified_at end,
  notification_error = left(error_text, 1000), updated_at = now()
 where reservation_id = reservation
$$;

-- Stripe events, recorded once (the webhook can be delivered more than once).
create function public.amapa_web_event_seen(event_id text, event_type text, intent text) returns boolean
language plpgsql security definer set search_path='' as $$
declare done timestamptz;
begin
 insert into amapa_web.stripe_events(id, type, payment_intent_id) values(event_id, event_type, intent)
 on conflict(id) do update set error = null returning processed_at into done;
 return done is not null;
end $$;

create function public.amapa_web_event_done(event_id text, reservation uuid, error_text text) returns void
language sql security definer set search_path='' as $$
 update amapa_web.stripe_events set reservation_id = coalesce(reservation, reservation_id),
  processed_at = case when error_text is null then now() end, error = left(error_text, 1000)
 where id = event_id
$$;

-- The old calendar URL of a space, answered by CALA's own feed. Its provider is
-- empty, so it leaves out every OTA's imported events, as the old export did.
create function public.amapa_web_calendar(listing text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare l amapa_web.listings;
begin
 l := amapa_web.listing(listing);
 if l.feed_token is null then raise exception 'NOT_FOUND'; end if;
 return jsonb_build_object('name', (select u.name from public.units u where u.id = l.unit_id))
  || public.pms_public_calendar(l.feed_token);
end $$;

-- ── 4. Installation ─────────────────────────────────────────────────────────
-- Creates the workspace "Casa Amapa" for its owner (an existing Supabase Auth
-- user) and imports the old website data. Runs once; later calls return it.
create function public.amapa_web_bootstrap(owner uuid, owner_email text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i amapa_web.installation; org uuid; prop uuid; plan uuid; owner_role uuid; house uuid; today date;
 legacy boolean := to_regclass('amapa_legacy.units') is not null;
 spaces jsonb; s jsonb; typ uuid; unit uuid; token text; slug text; fee integer;
 imported_reservations integer := 0; imported_prices integer := 0; imported_blocks integer := 0; imported_links integer := 0; skipped_links text[] := '{}';
 b record; gid uuid; rid uuid; fid uuid; target record; url text; v_provider text; st text; g_first text; g_last text; phone text;
 low date; high date;
begin
 if auth.uid() is not null then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
 select * into i from amapa_web.installation;
 if found then return jsonb_build_object('organizationId', i.organization_id, 'propertyId', i.property_id, 'created', false); end if;
 if not exists(select 1 from auth.users u where u.id = owner) then raise exception 'OWNER_NOT_FOUND'; end if;
 select r.id into owner_role from public.roles r where r.key = 'owner' and r.organization_id is null;

 insert into public.organizations(name, default_timezone) values('Casa Amapa', 'America/Mazatlan') returning id into org;
 insert into public.organization_members(organization_id, user_id, role_id, status, all_properties) values(org, owner, owner_role, 'active', true);
 insert into public.properties(organization_id, name, concept, timezone, city, address, onboarding_state)
 values(org, 'Casa Amapa', 'apartments', 'America/Mazatlan', 'Chacala, Nayarit', '', '{"complete":true}') returning id into prop;
 insert into public.property_settings(property_id, organization_id, check_in_from, check_out_until, locale)
 values(prop, org, '15:00', '11:00', 'es-MX');
 insert into public.rate_plans(organization_id, property_id, name) values(org, prop, 'Tarifa web') returning id into plan;
 today := (now() at time zone 'America/Mazatlan')::date;

 -- The spaces: the whole house is the parent of the three apartments, so a
 -- booking of one closes the other (CALA's units_conflict).
 if legacy then
  execute $q$ select coalesce(jsonb_agg(jsonb_build_object('slug', lower(id), 'name', name, 'price', price,
   'fee', add_stripe_commission, 'whole', is_whole_house, 'ical', to_jsonb(ical_urls)) order by is_whole_house desc, price desc, id), '[]'::jsonb)
   from amapa_legacy.units $q$ into spaces;
 end if;
 if coalesce(jsonb_array_length(spaces), 0) = 0 then
  spaces := '[{"slug":"amapa","name":"Amapa","price":11000,"fee":false,"whole":true,"ical":[]},
   {"slug":"tierra","name":"Tierra","price":4000,"fee":false,"whole":false,"ical":[]},
   {"slug":"agua","name":"Agua","price":2000,"fee":false,"whole":false,"ical":[]},
   {"slug":"aire","name":"Aire","price":2000,"fee":false,"whole":false,"ical":[]}]';
 end if;
 for s in select * from jsonb_array_elements(spaces) loop
  slug := s->>'slug';
  fee := case when (s->>'fee')::boolean then 500 else 0 end;
  insert into public.inventory_types(organization_id, property_id, name, code, sell_mode, max_occupancy, base_rate_minor, sort_order)
  values(org, prop, case when (s->>'whole')::boolean then 'Casa completa' else 'Departamento ' || (s->>'name') end, upper(slug), 'unit',
   case slug when 'tierra' then 4 when 'agua' then 2 when 'aire' then 2 when 'amapa' then 8 else case when (s->>'whole')::boolean then 8 else 2 end end,
   ((s->>'price')::numeric * 100)::bigint, case when (s->>'whole')::boolean then 0 else 1 end)
  returning id into typ;
  insert into public.units(organization_id, property_id, inventory_type_id, name, parent_unit_id)
  values(org, prop, typ, s->>'name', case when (s->>'whole')::boolean then null else house end) returning id into unit;
  if (s->>'whole')::boolean and house is null then house := unit;
  elsif house is not null and not (s->>'whole')::boolean then
   insert into public.inventory_relations(organization_id, property_id, parent_unit_id, child_unit_id) values(org, prop, house, unit);
  end if;
  token := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || slug, 'UTF8')), 'hex');
  insert into public.ical_feeds(organization_id, property_id, unit_id, token_hash, created_by)
  values(org, prop, unit, encode(sha256(convert_to(token, 'UTF8')), 'hex'), owner);
  insert into amapa_web.listings(slug, organization_id, property_id, unit_id, inventory_type_id, rate_plan_id, card_fee_bps, whole_house, feed_token, sort_order)
  values(slug, org, prop, unit, typ, plan, fee, (s->>'whole')::boolean, token, case when (s->>'whole')::boolean then 0 else 1 end);
  -- The OTA calendars the old admin imported; CALA's cron reads them from now on.
  for url in select jsonb_array_elements_text(coalesce(s->'ical', '[]'::jsonb)) loop
   v_provider := case when url ~* 'airbnb' then 'airbnb' when url ~* 'booking\.com' then 'booking'
    when url ~* 'vrbo|homeaway' then 'vrbo' when url ~* 'expedia' then 'expedia' else 'other' end;
   if url !~ '^https://[^[:space:]]+$' or exists(select 1 from public.calendar_links c where c.unit_id = unit and c.provider = v_provider) then
    skipped_links := skipped_links || (slug || ': ' || url);
   else
    insert into public.calendar_links(organization_id, property_id, unit_id, provider, url, created_by) values(org, prop, unit, v_provider, url, owner);
    imported_links := imported_links + 1;
   end if;
  end loop;
 end loop;
 insert into amapa_web.installation(organization_id, property_id, rate_plan_id, owner_id, admin_email)
 values(org, prop, plan, owner, nullif(lower(trim(coalesce(owner_email, ''))), ''));

 if legacy then
  -- Nightly prices.
  execute $q$ insert into public.rate_day(organization_id, property_id, rate_plan_id, inventory_type_id, stay_date, amount_minor, currency)
   select $1, $2, $3, l.inventory_type_id, d.date, d.price::bigint * 100, 'MXN'
   from amapa_legacy.daily_prices d join amapa_web.listings l on l.slug = lower(d.apartment_id)
   where d.price > 0 and d.date >= $4 - 30 $q$ using org, prop, plan, today;
  get diagnostics imported_prices = row_count;

  -- Admin e-mail of the old settings.
  if to_regclass('amapa_legacy.settings') is not null then
   execute $q$ update amapa_web.installation set admin_email = coalesce(
    (select nullif(lower(trim(s.admin_email)), '') from amapa_legacy.settings s where s.key = 'default'), admin_email) $q$;
  end if;

  -- Stays that hold dates: paid ones, and checkouts still waiting for Stripe.
  for b in execute $q$ select b.*, lower(b.apartment_id) slug from amapa_legacy.bookings b
   where b.status in ('confirmed','attention_required') or b.status in ('pending','processing') and coalesce(b.expires_at, now()) > now() - interval '1 day'
   order by b.check_in $q$ loop
   select * into target from amapa_web.listings where amapa_web.listings.slug = b.slug;
   if not found then continue; end if;
   gid := gen_random_uuid(); rid := gen_random_uuid();
   g_first := split_part(trim(b.guest_name), ' ', 1);
   g_last := trim(substr(trim(b.guest_name), length(g_first) + 1));
   phone := regexp_replace(coalesce(b.guest_phone, ''), '[^0-9+]', '', 'g');
   st := case when b.status in ('pending','processing') then 'pending'
    when b.check_out <= today then 'checked_out' when b.check_in <= today then 'checked_in' else 'confirmed' end;
   insert into public.guests(id, organization_id, first_name, last_name, email, phone_e164, language, notes)
   values(gid, org, coalesce(nullif(g_first, ''), 'Huésped'), g_last, nullif(lower(trim(b.guest_email)), ''),
    case when phone ~ '^\+[1-9][0-9]{6,14}$' then phone end, 'es',
    case when phone ~ '^\+[1-9][0-9]{6,14}$' or phone = '' then '' else 'Teléfono: ' || left(b.guest_phone, 40) end);
   insert into public.reservations(id, organization_id, property_id, guest_id, confirmation_code, arrival_date, departure_date, adults, children, status, source, currency, total_minor, notes, booked_at)
   values(rid, org, prop, gid, 'AMA-' || upper(substr(replace(b.id::text, '-', ''), 1, 8)), b.check_in, b.check_out, greatest(coalesce(b.guests, 1), 1), 0, st,
    case when b.is_manual then 'direct' else 'website' end, upper(coalesce(b.currency, 'mxn')), round(coalesce(b.total_price, 0)::numeric * 100)::bigint,
    concat_ws(E'\n', 'Importada del panel anterior de Casa Amapa.',
     case when b.deposit_percentage is not null and b.is_manual then 'Anticipo acordado: ' || b.deposit_percentage || '%' end,
     case when b.status = 'attention_required' then 'Revisar: ' || coalesce(b.payment_failure_reason, 'el pago requería atención') end,
     case when b.id_photo_url is not null then 'Identificación: ' || b.id_photo_url end), b.created_at);
   insert into public.reservation_units(organization_id, property_id, reservation_id, inventory_type_id, unit_id, rate_plan_id, arrival_date, departure_date, guests_count)
   values(org, prop, rid, target.inventory_type_id, target.unit_id, plan, b.check_in, b.check_out, greatest(coalesce(b.guests, 1), 1));
   insert into public.folios(organization_id, property_id, reservation_id, currency) values(org, prop, rid, upper(coalesce(b.currency, 'mxn'))) returning id into fid;
   insert into public.folio_items(organization_id, property_id, folio_id, type, description, unit_amount_minor, total_minor, service_date)
   values(org, prop, fid, 'room', 'Alojamiento', round(coalesce(b.total_price, 0)::numeric * 100)::bigint, round(coalesce(b.total_price, 0)::numeric * 100)::bigint, b.check_in);
   if coalesce(b.amount_paid_cents, 0) > 0 then
    insert into public.payments(organization_id, property_id, reservation_id, provider, provider_payment_id, amount_minor, currency, status, method_type, concept, note, received_at)
    values(org, prop, rid, case when b.stripe_payment_intent_id is not null then 'stripe' else 'legacy_import' end,
     coalesce(b.stripe_payment_intent_id, 'amapa-' || b.id), b.amount_paid_cents, upper(coalesce(b.currency, 'mxn')), 'succeeded',
     case when b.stripe_payment_intent_id is not null then 'card' else 'manual' end, 'prepayment',
     concat_ws(' ', 'Importado', nullif(upper(coalesce(b.payment_brand, '')), ''), case when b.payment_last4 is not null then '•••• ' || b.payment_last4 end),
     coalesce(b.paid_at, b.created_at));
   end if;
   if not b.is_manual and coalesce(b.payment_amount_cents, 0) > 0 then
    insert into amapa_web.checkouts(reservation_id, listing, payment_intent_id, amount_minor, currency, status, expires_at, amount_received_minor, paid_at,
     card_brand, card_last4, failure_reason, confirmation_sent_at, admin_notified_at, imported, created_at)
    values(rid, target.slug, b.stripe_payment_intent_id, b.payment_amount_cents, upper(coalesce(b.currency, 'mxn')),
     case b.status when 'confirmed' then 'confirmed' when 'attention_required' then 'attention_required' when 'processing' then 'processing' else 'pending' end,
     case when b.status = 'pending' then coalesce(b.expires_at, now() + interval '30 minutes') end,
     coalesce(b.amount_paid_cents, 0), b.paid_at, b.payment_brand, case when b.payment_last4 ~ '^[0-9]{4}$' then b.payment_last4 end,
     b.payment_failure_reason, coalesce(b.confirmation_email_sent_at, case when b.status in ('confirmed','attention_required') then now() end),
     coalesce(b.admin_notification_sent_at, case when b.status in ('confirmed','attention_required') then now() end), true, b.created_at);
   end if;
   low := least(coalesce(low, b.check_in), b.check_in); high := greatest(coalesce(high, b.check_out), b.check_out);
   imported_reservations := imported_reservations + 1;
  end loop;

  -- Dates closed by hand. OTA blocks are not copied: CALA imports them again
  -- from the calendar links above, keeping track of which OTA each one came from.
  for b in execute $q$ select d.*, lower(d.apartment_id) slug from amapa_legacy.blocked_dates d
   where not d.is_ota_block and d.end_date >= $1 - 1 $q$ using today loop
   select * into target from amapa_web.listings where amapa_web.listings.slug = b.slug;
   if not found then continue; end if;
   insert into public.inventory_blocks(organization_id, property_id, unit_id, start_date, end_date, reason, status)
   values(org, prop, target.unit_id, b.start_date, b.end_date + 1, coalesce(nullif(trim(b.reason), ''), 'Bloqueo del panel anterior'), 'active');
   low := least(coalesce(low, b.start_date), b.start_date); high := greatest(coalesce(high, b.end_date + 1), b.end_date + 1);
   imported_blocks := imported_blocks + 1;
  end loop;
 end if;

 perform pms_private.recalculate(prop, least(coalesce(low, today), today), greatest(coalesce(high, today + 1), today + 1));
 -- Importing history is not news: no bell for every old stay.
 delete from public.notifications where organization_id = org;
 insert into public.audit_logs(organization_id, property_id, actor_type, action, entity_type, entity_id, request_id, after_json)
 values(org, prop, 'system', 'amapa.install', 'property', prop, 'amapa:install', jsonb_build_object(
  'reservations', imported_reservations, 'prices', imported_prices, 'blocks', imported_blocks, 'calendarLinks', imported_links));
 return jsonb_build_object('organizationId', org, 'propertyId', prop, 'created', true,
  'imported', jsonb_build_object('reservations', imported_reservations, 'prices', imported_prices, 'blocks', imported_blocks,
   'calendarLinks', imported_links, 'skippedCalendarLinks', to_jsonb(skipped_links)));
end $$;

do $$ declare fn text; begin
 for fn in select unnest(array[
  'public.amapa_web_catalog()','public.amapa_web_unavailable(text)','public.amapa_web_hold(text,date,date,integer,jsonb,integer)',
  'public.amapa_web_attach_intent(uuid,text)','public.amapa_web_apply_intent(text,uuid,text,bigint,text,text,text,text)',
  'public.amapa_web_expire(uuid,text)','public.amapa_web_due_checkouts(integer)','public.amapa_web_checkout(uuid)',
  'public.amapa_web_unnotified(integer)','public.amapa_web_mark_notified(uuid,boolean,boolean,text)',
  'public.amapa_web_event_seen(text,text,text)','public.amapa_web_event_done(text,uuid,text)',
  'public.amapa_web_calendar(text)','public.amapa_web_bootstrap(uuid,text)']) loop
  execute format('revoke all on function %s from public,anon,authenticated', fn);
  execute format('grant execute on function %s to service_role', fn);
 end loop;
 for fn in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'amapa_web' loop
  execute format('revoke all on function %s from public,anon,authenticated', fn);
 end loop;
end $$;
