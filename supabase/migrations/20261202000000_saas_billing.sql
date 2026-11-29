-- CALA as a subscription product (SaaS).
--
-- * public.plans                      catalogue: price and limits per plan.
-- * public.organization_subscriptions one row per customer organization. Written
--                                     only by the server (service role): sign-up
--                                     and the Stripe webhook. Members can read it.
-- * public.billing_events             processed Stripe event ids (idempotency).
--
-- Enforcement lives in the database so no client can skip it:
-- * Plan limits: triggers on properties and units (count per organization /
--   per property) with an advisory lock against concurrent inserts.
-- * Lapsed subscription (trial over, cancelled, unpaid): the workspace becomes
--   read-only. pms_private.require_access refuses every non-".read" permission,
--   so all write RPCs stop while the data stays visible and exportable.
-- * Organizations are created only by the server (sign-up), never by a signed-in
--   user calling pms_command('organization.create') directly. Otherwise anyone
--   could open unlimited free workspaces.
--
-- Organizations WITHOUT a subscription row are "unmanaged": no limits, never
-- read-only. Only the database owner can create those (SQL editor, tests,
-- supabase/first-organization.sql), e.g. your own internal workspace.

create table public.plans (
 key text primary key check (key ~ '^[a-z][a-z0-9_]{1,30}$'),
 name text not null,
 price_minor bigint not null check (price_minor >= 0),
 currency char(3) not null default 'MXN',
 max_properties integer not null check (max_properties between 1 and 1000),
 max_units_per_property integer not null check (max_units_per_property between 1 and 10000),
 sort_order integer not null default 0,
 active boolean not null default true
);
insert into public.plans(key, name, price_minor, max_properties, max_units_per_property, sort_order) values
 ('esencial', 'Esencial', 79900, 2, 20, 1),
 ('pro', 'Pro', 110000, 5, 40, 2);

create table public.organization_subscriptions (
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 plan_key text not null references public.plans(key),
 status text not null check (status in ('trialing','active','past_due','unpaid','canceled','incomplete','incomplete_expired','paused')),
 trial_ends_at timestamptz,
 current_period_end timestamptz,
 cancel_at_period_end boolean not null default false,
 stripe_customer_id text unique,
 stripe_subscription_id text unique,
 billing_email text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);

create table public.billing_events (
 id text primary key check (length(id) between 3 and 255),
 type text not null,
 organization_id uuid references public.organizations(id) on delete set null,
 received_at timestamptz not null default now()
);

alter table public.plans enable row level security;
alter table public.organization_subscriptions enable row level security;
alter table public.billing_events enable row level security;
revoke all on public.plans, public.organization_subscriptions, public.billing_events from public, anon, authenticated;
grant select on public.plans to authenticated;
grant select on public.organization_subscriptions to authenticated;
create policy plans_read on public.plans for select to authenticated using (active);
create policy subscriptions_read on public.organization_subscriptions for select to authenticated
 using (pms_private.can_access(organization_id, 'property.read'));
-- billing_events: no policy at all → only the service role reads or writes it.

-- ---------------------------------------------------------------------------
-- Rules

/** Limits of an organization; null when it is unmanaged (no subscription row). */
create function pms_private.plan_limits(org uuid)
returns table(max_properties integer, max_units_per_property integer)
language sql stable security definer set search_path = '' as $$
 select p.max_properties, p.max_units_per_property
 from public.organization_subscriptions s join public.plans p on p.key = s.plan_key
 where s.organization_id = org;
$$;

/** Whether the workspace accepts changes (true for unmanaged organizations). */
create function pms_private.subscription_writable(org uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select coalesce((
  select case
   when s.status = 'active' then true
   when s.status = 'trialing' then coalesce(s.trial_ends_at, now()) > now()
   -- Stripe keeps retrying a failed renewal; keep working meanwhile (7 days).
   when s.status = 'past_due' then coalesce(s.current_period_end, now()) + interval '7 days' > now()
   -- Cancelled at period end: usable until the paid period is over.
   when s.status = 'canceled' then coalesce(s.current_period_end, now()) > now()
   else false end
  from public.organization_subscriptions s where s.organization_id = org
 ), true);
$$;

create or replace function pms_private.require_access(org uuid, perm text, prop uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
 if not pms_private.can_access(org, perm, prop) then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 if perm not like '%.read' and not pms_private.subscription_writable(org) then
  raise exception 'SUBSCRIPTION_INACTIVE';
 end if;
end $$;

create function pms_private.enforce_property_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare lim integer; used integer;
begin
 select l.max_properties into lim from pms_private.plan_limits(new.organization_id) l;
 if lim is null then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('cala-plan:' || new.organization_id::text, 0));
 select count(*) into used from public.properties where organization_id = new.organization_id;
 if used >= lim then raise exception 'PLAN_PROPERTY_LIMIT'; end if;
 return new;
end $$;

create function pms_private.enforce_unit_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare lim integer; used integer;
begin
 select l.max_units_per_property into lim from pms_private.plan_limits(new.organization_id) l;
 if lim is null then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended('cala-plan-units:' || new.property_id::text, 0));
 select count(*) into used from public.units where property_id = new.property_id;
 if used >= lim then raise exception 'PLAN_UNIT_LIMIT'; end if;
 return new;
end $$;

/** Workspaces are opened by the server at sign-up, never by a signed-in user. */
create function pms_private.guard_organization_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
 if auth.uid() is not null then raise exception 'ORGANIZATION_CREATE_DISABLED' using errcode = '42501'; end if;
 return new;
end $$;

create trigger plan_property_limit before insert on public.properties
 for each row execute function pms_private.enforce_property_limit();
create trigger plan_unit_limit before insert on public.units
 for each row execute function pms_private.enforce_unit_limit();
create trigger organization_insert_guard before insert on public.organizations
 for each row execute function pms_private.guard_organization_insert();

-- ---------------------------------------------------------------------------
-- Read model for the "Suscripción" screen.

create function public.pms_billing_overview(org uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
 if auth.uid() is null or not pms_private.can_access(org, 'property.read') then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 select jsonb_build_object(
  'subscription', (select to_jsonb(s) - 'stripe_customer_id' - 'stripe_subscription_id'
                    || jsonb_build_object('has_customer', s.stripe_customer_id is not null,
                                          'has_subscription', s.stripe_subscription_id is not null)
                   from public.organization_subscriptions s where s.organization_id = org),
  'writable', pms_private.subscription_writable(org),
  'plans', coalesce((select jsonb_agg(to_jsonb(p) order by p.sort_order) from public.plans p where p.active), '[]'::jsonb),
  'usage', jsonb_build_object(
   'properties', (select count(*) from public.properties where organization_id = org),
   'members', (select count(*) from public.organization_members where organization_id = org and status = 'active'),
   'by_property', coalesce((
     select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name,
            'units', (select count(*) from public.units u where u.property_id = p.id)) order by p.created_at)
     from public.properties p where p.organization_id = org), '[]'::jsonb)
  )
 ) into result;
 return result;
end $$;

revoke all on function pms_private.plan_limits(uuid), pms_private.subscription_writable(uuid),
 pms_private.enforce_property_limit(), pms_private.enforce_unit_limit(), pms_private.guard_organization_insert()
 from public, anon, authenticated;
revoke all on function public.pms_billing_overview(uuid) from public, anon;
grant execute on function public.pms_billing_overview(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Sign-up: one atomic call opens a customer's workspace (server only).
-- Idempotent: a person who already owns a workspace gets it back.

create function public.pms_provision_workspace(
 owner_id uuid, business_name text, plan text, concept text, trial_days integer, billing_email text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare org uuid; prop uuid; typ uuid; owner_role uuid; existing uuid; whole boolean;
begin
 if auth.uid() is not null then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
 if length(trim(coalesce(business_name, ''))) not between 1 and 160 then raise exception 'INVALID_NAME'; end if;
 if not exists(select 1 from public.plans p where p.key = plan and p.active) then raise exception 'INVALID_PLAN'; end if;
 if concept not in ('entire_home','hotel','boutique_hotel','villas','apartments','aparthotel','hostel','bed_and_breakfast','inn','cabins','glamping','resort','camping','multi_unit_complex','other') then
  raise exception 'INVALID_CONCEPT';
 end if;
 if trial_days not between 0 and 60 then raise exception 'INVALID_TRIAL'; end if;
 perform pg_advisory_xact_lock(hashtextextended('cala-provision:' || owner_id::text, 0));
 select owner_role_id into owner_role from (select id owner_role_id from public.roles where key = 'owner' and organization_id is null) r;
 select m.organization_id into existing from public.organization_members m
  where m.user_id = owner_id and m.role_id = owner_role order by m.joined_at limit 1;
 if existing is not null then
  return jsonb_build_object('organizationId', existing, 'created', false);
 end if;
 insert into public.organizations(name) values (trim(business_name)) returning id into org;
 insert into public.organization_members(organization_id, user_id, role_id, status, all_properties)
  values (org, owner_id, owner_role, 'active', true);
 insert into public.organization_subscriptions(organization_id, plan_key, status, trial_ends_at, billing_email)
  values (org, plan, case when trial_days > 0 then 'trialing' else 'incomplete' end,
          case when trial_days > 0 then now() + make_interval(days => trial_days) end, lower(billing_email));
 whole := concept = 'entire_home';
 insert into public.properties(organization_id, name, concept, onboarding_state)
  values (org, trim(business_name), concept, '{"complete":true}') returning id into prop;
 insert into public.property_settings(property_id, organization_id) values (prop, org);
 insert into public.inventory_types(organization_id, property_id, name, sell_mode, max_occupancy, base_rate_minor)
  values (org, prop, case when whole then 'Alojamiento completo' else 'Habitación estándar' end, 'unit', 2, 100000)
  returning id into typ;
 insert into public.units(organization_id, property_id, inventory_type_id, name)
  values (org, prop, typ, case when whole then trim(business_name) else 'Habitación 1' end);
 insert into public.rate_plans(organization_id, property_id, name) values (org, prop, 'Tarifa flexible');
 return jsonb_build_object('organizationId', org, 'propertyId', prop, 'created', true);
end $$;
revoke all on function public.pms_provision_workspace(uuid, text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.pms_provision_workspace(uuid, text, text, text, integer, text) to service_role;
