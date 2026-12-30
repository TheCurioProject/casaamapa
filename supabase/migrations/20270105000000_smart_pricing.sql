-- Precios inteligentes, port of CALA 20261217000000_pricing for Casa Amapa: price
-- suggestions, forecast and year-over-year for whoever may change rates (single
-- installation: no plans).
--
-- The suggestions, the forecast and the comparison are computed in the
-- browser from the data the panel already has, so they cost nothing. The database only keeps each room type's limits (floor, ceiling,
-- largest step, rounding, style) and applies the prices the hotel chose:
-- nothing changes a price by itself.

-- ---------------------------------------------------------------------------
-- 0. The property's own today (its time zone)

create function pms_private.pricing_today(prop uuid) returns date
language sql stable security definer set search_path = '' as $$
 select (now() at time zone coalesce((select p.timezone from public.properties p where p.id = prop), 'America/Mexico_City'))::date;
$$;
revoke all on function pms_private.pricing_today(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Limits per room type (server only; read and written through pms_pricing)

create table pms_private.pricing_rules(
 organization_id uuid not null,
 property_id uuid not null,
 inventory_type_id uuid primary key references public.inventory_types(id) on delete cascade,
 floor_minor bigint check (floor_minor between 100 and 100000000000),
 ceiling_minor bigint check (ceiling_minor between 100 and 100000000000),
 max_step_bps integer not null default 2000 check (max_step_bps between 300 and 5000),
 rounding_minor integer not null default 1000 check (rounding_minor in (1, 100, 500, 1000, 5000, 10000)),
 style text not null default 'balanced' check (style in ('conservative', 'balanced', 'dynamic')),
 version integer not null default 1,
 updated_by uuid,
 updated_at timestamptz not null default now(),
 check (floor_minor is null or ceiling_minor is null or ceiling_minor >= floor_minor)
);
create index pricing_rules_property on pms_private.pricing_rules(property_id);
alter table pms_private.pricing_rules enable row level security;
revoke all on pms_private.pricing_rules from public, anon, authenticated, service_role;
create trigger refuse_truncate before truncate on pms_private.pricing_rules for each statement execute function pms_private.refuse_truncate();

-- ---------------------------------------------------------------------------
-- 2. The panel (member's session)

create function public.pms_pricing(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 kind text := coalesce(command->>'type', ''); org uuid; prop uuid; v jsonb := coalesce(command->'value', '{}');
 plan uuid; item jsonb; type_id uuid; day date; amount bigint; existing bigint; today date; applied integer := 0;
 types uuid[] := '{}'; currency char(3); x pms_private.pricing_rules;
begin
 if auth.uid() is null or not pms_private.session_alive() then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 if length(command::text) > 60000 then raise exception 'COMMAND_TOO_LARGE'; end if;
 begin
  org := (command->>'organizationId')::uuid; prop := (command->>'propertyId')::uuid;
 exception when others then raise exception 'VALIDATION';
 end;
 if not exists(select 1 from public.properties p where p.id = prop and p.organization_id = org) then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;

 if kind = 'read' then
  perform pms_private.require_access(org, 'property.read', prop);
  return jsonb_build_object(
   'allowed', true,
   'today', pms_private.pricing_today(prop),
   'rules', coalesce((select jsonb_agg(jsonb_build_object('inventoryTypeId', r.inventory_type_id, 'floorMinor', r.floor_minor,
     'ceilingMinor', r.ceiling_minor, 'maxStepBps', r.max_step_bps, 'roundingMinor', r.rounding_minor, 'style', r.style,
     'version', r.version, 'updatedAt', r.updated_at))
    from pms_private.pricing_rules r where r.property_id = prop), '[]'));
 end if;

 perform pms_private.require_access(org, 'rates.write', prop);
 if not pms_private.subscription_writable(org) then raise exception 'SUBSCRIPTION_INACTIVE'; end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text, 0));

 begin
 if kind = 'rules.save' then
  type_id := (v->>'inventoryTypeId')::uuid;
  if not exists(select 1 from public.inventory_types t where t.id = type_id and t.property_id = prop and t.organization_id = org) then
   raise exception 'NOT_FOUND';
  end if;
  select * into x from pms_private.pricing_rules where inventory_type_id = type_id for update;
  if coalesce(x.version, 0) <> coalesce((v->>'version')::integer, 0) then raise exception 'VERSION_CONFLICT'; end if;
  insert into pms_private.pricing_rules(organization_id, property_id, inventory_type_id, floor_minor, ceiling_minor, max_step_bps,
   rounding_minor, style, updated_by)
  values(org, prop, type_id, (v->>'floorMinor')::bigint, (v->>'ceilingMinor')::bigint, coalesce((v->>'maxStepBps')::integer, 2000),
   coalesce((v->>'roundingMinor')::integer, 1000), coalesce(v->>'style', 'balanced'), auth.uid())
  on conflict (inventory_type_id) do update set floor_minor = excluded.floor_minor, ceiling_minor = excluded.ceiling_minor,
   max_step_bps = excluded.max_step_bps, rounding_minor = excluded.rounding_minor, style = excluded.style,
   version = pms_private.pricing_rules.version + 1, updated_by = auth.uid(), updated_at = now();
  perform pms_private.audit(org, prop, 'pricing.rules', type_id, gen_random_uuid()::text,
   jsonb_build_object('message', 'Límites de precio actualizados', 'floor', v->'floorMinor', 'ceiling', v->'ceilingMinor', 'style', v->'style'));

 elsif kind = 'apply' then
  -- Only the price changes: each night keeps its restrictions (minimum stay, closed, arrival/departure).
  plan := (v->>'ratePlanId')::uuid;
  if not exists(select 1 from public.rate_plans p where p.id = plan and p.property_id = prop and p.organization_id = org) then
   raise exception 'NOT_FOUND';
  end if;
  if jsonb_typeof(v->'nights') <> 'array' or jsonb_array_length(v->'nights') not between 1 and 400 then raise exception 'VALIDATION'; end if;
  today := pms_private.pricing_today(prop);
  select p.currency into currency from public.properties p where p.id = prop;
  for item in select * from jsonb_array_elements(v->'nights') loop
   type_id := (item->>'inventoryTypeId')::uuid;
   day := (item->>'date')::date;
   amount := (item->>'amountMinor')::bigint;
   if amount is null or amount < 100 or amount > 100000000000 or day is null or day < today or day > today + 730 then
    raise exception 'VALIDATION';
   end if;
   if not (type_id = any(types)) then
    if not exists(select 1 from public.inventory_types t where t.id = type_id and t.property_id = prop and t.organization_id = org) then
     raise exception 'NOT_FOUND';
    end if;
    types := types || type_id;
   end if;
   select r.version into existing from public.rate_day r
    where r.rate_plan_id = plan and r.inventory_type_id = type_id and r.stay_date = day and r.occupancy_key = 'base' for update;
   if coalesce(existing, 0) <> coalesce((item->>'version')::bigint, 0) then raise exception 'VERSION_CONFLICT'; end if;
   insert into public.rate_day(organization_id, property_id, rate_plan_id, inventory_type_id, stay_date, amount_minor, currency)
   values(org, prop, plan, type_id, day, amount, currency)
   on conflict (rate_plan_id, inventory_type_id, stay_date, occupancy_key) do update
    set amount_minor = excluded.amount_minor, version = public.rate_day.version + 1;
   applied := applied + 1;
  end loop;
  -- Channels and the website see the new prices like any other change of rates.
  insert into public.outbox_events(organization_id, property_id, type, entity_id) values(org, prop, 'rates.changed', plan);
  perform pms_private.audit(org, prop, 'pricing.apply', plan, gen_random_uuid()::text,
   jsonb_build_object('message', format('%s precios sugeridos aplicados', applied), 'nights', applied));
  return jsonb_build_object('applied', applied);

 else
  raise exception 'VALIDATION';
 end if;
 exception
  when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow
   or numeric_value_out_of_range then raise exception 'VALIDATION';
 end;
 return jsonb_build_object('ok', true);
end $$;

revoke all on function public.pms_pricing(jsonb) from public, anon;
grant execute on function public.pms_pricing(jsonb) to authenticated;
