-- Manual reservations: the host can write the total agreed with the guest
-- (command.totalMinor). Without it the price still comes from the rate plan.
-- Same function as 20260922001000_inventory_rpc.sql otherwise; privileges are kept.
create or replace function public.pms_save_reservation(command jsonb,idempotency_key text) returns jsonb language plpgsql security definer set search_path='' as $$
 declare org uuid:=(command->>'organizationId')::uuid;prop uuid:=(command->>'propertyId')::uuid;rid uuid:=coalesce((command->>'id')::uuid,gen_random_uuid());guest uuid:=(command->>'guestId')::uuid;type_id uuid:=(command->>'inventoryTypeId')::uuid;unit uuid:=(command->>'unitId')::uuid;plan uuid:=(command->>'ratePlanId')::uuid;arrival date:=(command->>'arrival')::date;departure date:=(command->>'departure')::date;status text:=command->>'status';old public.reservations;cached jsonb;day date;rate public.rate_day;subtotal bigint:=0;amount bigint;base bigint;tax_bps integer;total bigint;manual bigint:=nullif(command->>'totalMinor','')::bigint;currency char(3);folio uuid;begin
 perform pms_private.require_access(org,'reservation.write',prop);
 cached:=pms_private.idempotency_start(org,idempotency_key,command);if cached is not null then return cached;end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text,0));
 if not pms_private.can_guest(org,guest) then raise exception 'FORBIDDEN_GUEST' using errcode='42501';end if;
 if not exists(select 1 from public.rate_plans p where p.id=plan and p.property_id=prop and p.active) then raise exception 'INVALID_RATE_PLAN';end if;
 if status not in ('draft','pending','confirmed') or status is null then raise exception 'INVALID_STATUS';end if;
 if departure<=arrival or departure-arrival>730 then raise exception 'INVALID_DATES';end if;
 if command ? 'id' then select * into old from public.reservations r where r.id=rid and r.organization_id=org and r.property_id=prop for update;if not found then raise exception 'NOT_FOUND';end if;if old.version<>(command->>'version')::bigint then raise exception 'VERSION_CONFLICT';end if;if old.status not in ('draft','pending','confirmed') or old.status<>status then raise exception 'INVALID_TRANSITION';end if;end if;
 select t.base_rate_minor into base from public.inventory_types t where t.id=type_id and t.property_id=prop and t.active;if base is null then raise exception 'INVALID_INVENTORY';end if;
 select p.currency into currency from public.properties p where p.id=prop;
 for day in select generate_series(arrival,departure-1,interval '1 day')::date loop
  select * into rate from public.rate_day d where d.rate_plan_id=plan and d.inventory_type_id=type_id and d.stay_date=day and d.occupancy_key='base';
  if found then if rate.closed or departure-arrival<rate.min_stay or departure-arrival>rate.max_stay or day=arrival and rate.cta then raise exception 'RATE_RESTRICTION';end if;amount:=rate.amount_minor;else amount:=base;end if;subtotal:=subtotal+amount;
 end loop;
 if exists(select 1 from public.rate_day d where d.rate_plan_id=plan and d.inventory_type_id=type_id and d.stay_date=departure and d.ctd) then raise exception 'DEPARTURE_CLOSED';end if;
 select s.tax_bps into tax_bps from public.property_settings s where s.property_id=prop;total:=subtotal+round(subtotal::numeric*coalesce(tax_bps,0)/10000)::bigint;
 -- A price agreed with the guest replaces the rate plan's (tax included, split back out for the folio).
 if manual is not null then
  perform pms_private.require_access(org,'finance.write',prop);
  if manual<0 or manual>100000000000 then raise exception 'INVALID_AMOUNT';end if;
  total:=manual;subtotal:=round(manual::numeric*10000/(10000+coalesce(tax_bps,0)))::bigint;
 end if;
 if status<>'draft' then perform pms_private.assert_inventory(prop,type_id,unit,arrival,departure,rid,(command->>'adults')::integer+(command->>'children')::integer);end if;
 insert into public.reservations(id,organization_id,property_id,guest_id,confirmation_code,arrival_date,departure_date,adults,children,status,source,currency,total_minor,notes)
 values(rid,org,prop,guest,'EST-'||upper(substr(rid::text,1,8)),arrival,departure,(command->>'adults')::integer,(command->>'children')::integer,status,'direct',currency,total,coalesce(command->>'notes',''))
 on conflict(id) do update set guest_id=excluded.guest_id,arrival_date=excluded.arrival_date,departure_date=excluded.departure_date,adults=excluded.adults,children=excluded.children,total_minor=excluded.total_minor,notes=excluded.notes,version=public.reservations.version+1;
 delete from public.reservation_units where reservation_id=rid;
 insert into public.reservation_units(organization_id,property_id,reservation_id,inventory_type_id,unit_id,rate_plan_id,arrival_date,departure_date,guests_count) values(org,prop,rid,type_id,unit,plan,arrival,departure,(command->>'adults')::integer+(command->>'children')::integer);
 insert into public.folios(organization_id,property_id,reservation_id,currency) values(org,prop,rid,currency) on conflict(reservation_id) do nothing;
 select f.id into folio from public.folios f where f.reservation_id=rid;
 if exists(select 1 from public.folio_items i where i.folio_id=folio and i.type='room') then update public.folio_items set unit_amount_minor=subtotal,tax_minor=total-subtotal,total_minor=total,service_date=arrival where folio_id=folio and type='room';else insert into public.folio_items(organization_id,property_id,folio_id,type,description,unit_amount_minor,tax_minor,total_minor,service_date) values(org,prop,folio,'room','Alojamiento',subtotal,total-subtotal,total,arrival);end if;
 perform pms_private.recalculate(prop,least(arrival,coalesce(old.arrival_date,arrival)),greatest(departure,coalesce(old.departure_date,departure)));
 perform pms_private.audit(org,prop,'reservation.save',rid,idempotency_key,jsonb_build_object('status',status,'version',coalesce(old.version,0)+1));
 insert into public.outbox_events(organization_id,property_id,type,entity_id) values(org,prop,case when old.id is null then 'reservation.created' else 'reservation.updated' end,rid);
 return pms_private.idempotency_finish(org,idempotency_key,jsonb_build_object('id',rid,'message','Reserva guardada'));
 end $$;
