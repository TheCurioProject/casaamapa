-- Port of CALA 20261229000000_rates_batch for Casa Amapa.
-- Tarifas y restricciones › Precio por lote: many nights of many room types in
-- one go, all or nothing. Only the price changes: each night keeps its
-- restrictions (minimum stay, closed, arrivals and departures).
--
-- value: {"ratePlanId": uuid, "types": [{"id": uuid, "nights": [["2026-12-24", 250000, 3], …]}]}
--        (date, new price in minor units, version seen; 0 when the night has no row)

create function public.pms_rates_batch(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
 org uuid; prop uuid; plan uuid; v jsonb := coalesce(command->'value', '{}'); today date; cur char(3);
 nights jsonb; asked integer; applied integer;
begin
 if auth.uid() is null or not pms_private.session_alive() then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 if length(command::text) > 200000 then raise exception 'COMMAND_TOO_LARGE'; end if;
 begin
  org := (command->>'organizationId')::uuid; prop := (command->>'propertyId')::uuid; plan := (v->>'ratePlanId')::uuid;
 exception when others then raise exception 'VALIDATION';
 end;
 if not exists(select 1 from public.properties p where p.id = prop and p.organization_id = org) then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 perform pms_private.require_access(org, 'rates.write', prop);
 if not pms_private.subscription_writable(org) then raise exception 'SUBSCRIPTION_INACTIVE'; end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text, 0));
 if not exists(select 1 from public.rate_plans p where p.id = plan and p.property_id = prop and p.organization_id = org) then
  raise exception 'NOT_FOUND';
 end if;
 today := pms_private.pricing_today(prop);
 select p.currency into cur from public.properties p where p.id = prop;

 begin
  if coalesce(jsonb_typeof(v->'types'), '') <> 'array' then raise exception 'VALIDATION'; end if;
  select jsonb_agg(jsonb_build_object('t', (t->>'id')::uuid, 'd', (n->>0)::date, 'a', (n->>1)::bigint, 'v', (n->>2)::bigint)), count(*)
   into nights, asked
   from jsonb_array_elements(v->'types') t cross join lateral jsonb_array_elements(t->'nights') n;
  if asked not between 1 and 3000 then raise exception 'VALIDATION'; end if;
  if exists(select 1 from jsonb_to_recordset(nights) x(t uuid, d date, a bigint, v bigint)
    where x.t is null or x.d is null or x.a is null or x.v is null or x.a not between 100 and 100000000000 or x.d < today or x.d > today + 730)
   or (select count(distinct (x.t, x.d)) from jsonb_to_recordset(nights) x(t uuid, d date)) <> asked then
   raise exception 'VALIDATION';
  end if;
 exception
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range
   or invalid_parameter_value then raise exception 'VALIDATION';
 end;
 if exists(select 1 from (select distinct x.t from jsonb_to_recordset(nights) x(t uuid)) x
   where not exists(select 1 from public.inventory_types i where i.id = x.t and i.property_id = prop and i.organization_id = org)) then
  raise exception 'NOT_FOUND';
 end if;

 -- Someone else changed one of these nights: nothing is written.
 perform 1 from public.rate_day r join jsonb_to_recordset(nights) x(t uuid, d date) on r.inventory_type_id = x.t and r.stay_date = x.d
  where r.rate_plan_id = plan and r.occupancy_key = 'base' for update of r;
 if exists(select 1 from jsonb_to_recordset(nights) x(t uuid, d date, v bigint)
   left join public.rate_day r on r.rate_plan_id = plan and r.inventory_type_id = x.t and r.stay_date = x.d and r.occupancy_key = 'base'
   where coalesce(r.version, 0) <> x.v) then
  raise exception 'VERSION_CONFLICT';
 end if;

 insert into public.rate_day(organization_id, property_id, rate_plan_id, inventory_type_id, stay_date, amount_minor, currency)
  select org, prop, plan, x.t, x.d, x.a, cur from jsonb_to_recordset(nights) x(t uuid, d date, a bigint)
  on conflict (rate_plan_id, inventory_type_id, stay_date, occupancy_key) do update
   set amount_minor = excluded.amount_minor, version = public.rate_day.version + 1;
 get diagnostics applied = row_count;
 -- Channels and the website see the new prices like any other change of rates.
 insert into public.outbox_events(organization_id, property_id, type, entity_id) values(org, prop, 'rates.changed', plan);
 perform pms_private.audit(org, prop, 'rates.batch', plan, gen_random_uuid()::text,
  jsonb_build_object('message', format('%s precios cambiados por lote', applied), 'nights', applied));
 return jsonb_build_object('applied', applied);
end $$;

revoke all on function public.pms_rates_batch(jsonb) from public, anon;
grant execute on function public.pms_rates_batch(jsonb) to authenticated;
