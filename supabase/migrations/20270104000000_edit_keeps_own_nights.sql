-- Port of CALA 20261228000000_edit_keeps_own_nights for Casa Amapa.
-- Editing a stay (its price, guest, notes…) no longer asks for the nights it
-- already has: a connected calendar often brings the same stay back as a block
-- over the same room, and the edition ended in UNIT_CONFLICT. Only added nights,
-- another room or type, and drafts being confirmed are checked.
-- Keeps the agreed price of 20270102000000_manual_reservation_price (totalMinor,
-- taxes included, finance.write). Same signatures, so the grants stay.

-- Same as 20270102000000 plus the nights the stay already holds.
create or replace function public.pms_save_reservation(command jsonb,idempotency_key text) returns jsonb language plpgsql security definer set search_path='' as $$
 declare org uuid:=(command->>'organizationId')::uuid;prop uuid:=(command->>'propertyId')::uuid;rid uuid:=coalesce((command->>'id')::uuid,gen_random_uuid());guest uuid:=(command->>'guestId')::uuid;type_id uuid:=(command->>'inventoryTypeId')::uuid;unit uuid:=(command->>'unitId')::uuid;plan uuid:=(command->>'ratePlanId')::uuid;arrival date:=(command->>'arrival')::date;departure date:=(command->>'departure')::date;status text:=command->>'status';old public.reservations;cached jsonb;day date;rate public.rate_day;subtotal bigint:=0;amount bigint;base bigint;tax_bps integer;total bigint;currency char(3);folio uuid;
 agreed bigint:=nullif(command->>'totalMinor','')::bigint;
 held public.reservation_units;same_stay boolean;people integer:=(command->>'adults')::integer+(command->>'children')::integer;begin
 perform pms_private.require_access(org,'reservation.write',prop);
 if agreed is not null then
  perform pms_private.require_access(org,'finance.write',prop);
  if agreed<0 or agreed>100000000000 then raise exception 'INVALID_PRICE';end if;
 end if;
 cached:=pms_private.idempotency_start(org,idempotency_key,command);if cached is not null then return cached;end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text,0));
 if not pms_private.can_guest(org,guest) then raise exception 'FORBIDDEN_GUEST' using errcode='42501';end if;
 if not exists(select 1 from public.rate_plans p where p.id=plan and p.property_id=prop and p.active) then raise exception 'INVALID_RATE_PLAN';end if;
 if status not in ('draft','pending','confirmed') or status is null then raise exception 'INVALID_STATUS';end if;
 if departure<=arrival or departure-arrival>730 then raise exception 'INVALID_DATES';end if;
 if command ? 'id' then select * into old from public.reservations r where r.id=rid and r.organization_id=org and r.property_id=prop for update;if not found then raise exception 'NOT_FOUND';end if;if old.version<>(command->>'version')::bigint then raise exception 'VERSION_CONFLICT';end if;if old.status not in ('draft','pending','confirmed') or old.status<>status then raise exception 'INVALID_TRANSITION';end if;end if;
 -- The room (or type) this stay already occupies. Those nights are its own.
 if old.id is not null and old.status<>'draft' then
  select u.* into held from public.reservation_units u where u.reservation_id=rid and u.inventory_type_id=type_id and u.unit_id is not distinct from unit and u.arrival_date<departure and u.departure_date>arrival limit 1;
 end if;
 select t.base_rate_minor into base from public.inventory_types t where t.id=type_id and t.property_id=prop and t.active;if base is null then raise exception 'INVALID_INVENTORY';end if;
 -- Rules changed after booking do not apply to a stay that keeps its dates and plan.
 same_stay:=held.id is not null and held.arrival_date=arrival and held.departure_date=departure and held.rate_plan_id is not distinct from plan;
 select p.currency into currency from public.properties p where p.id=prop;
 for day in select generate_series(arrival,departure-1,interval '1 day')::date loop
  select * into rate from public.rate_day d where d.rate_plan_id=plan and d.inventory_type_id=type_id and d.stay_date=day and d.occupancy_key='base';
  if found then if not same_stay and (rate.closed or departure-arrival<rate.min_stay or departure-arrival>rate.max_stay or day=arrival and rate.cta) then raise exception 'RATE_RESTRICTION';end if;amount:=rate.amount_minor;else amount:=base;end if;subtotal:=subtotal+amount;
 end loop;
 if not same_stay and exists(select 1 from public.rate_day d where d.rate_plan_id=plan and d.inventory_type_id=type_id and d.stay_date=departure and d.ctd) then raise exception 'DEPARTURE_CLOSED';end if;
 select s.tax_bps into tax_bps from public.property_settings s where s.property_id=prop;total:=subtotal+round(subtotal::numeric*coalesce(tax_bps,0)/10000)::bigint;
 -- The agreed price is what the guest pays: the tax is taken out of it, not added.
 if agreed is not null then total:=agreed;subtotal:=round(agreed::numeric*10000/(10000+coalesce(tax_bps,0)))::bigint;end if;
 if held.id is not null then
  -- Only the added nights have to be free: a connected calendar often repeats
  -- this same stay as a block, and that must not stop its edition.
  if people>held.guests_count and not exists(select 1 from public.inventory_types t where t.id=type_id and t.max_occupancy>=people) then raise exception 'INVALID_INVENTORY_OR_OCCUPANCY';end if;
  if arrival<held.arrival_date then perform pms_private.assert_inventory(prop,type_id,unit,arrival,held.arrival_date,rid,people);end if;
  if departure>held.departure_date then perform pms_private.assert_inventory(prop,type_id,unit,held.departure_date,departure,rid,people);end if;
 elsif status<>'draft' then perform pms_private.assert_inventory(prop,type_id,unit,arrival,departure,rid,people);end if;
 insert into public.reservations(id,organization_id,property_id,guest_id,confirmation_code,arrival_date,departure_date,adults,children,status,source,currency,total_minor,notes)
 values(rid,org,prop,guest,'EST-'||upper(substr(rid::text,1,8)),arrival,departure,(command->>'adults')::integer,(command->>'children')::integer,status,'direct',currency,total,coalesce(command->>'notes',''))
 on conflict(id) do update set guest_id=excluded.guest_id,arrival_date=excluded.arrival_date,departure_date=excluded.departure_date,adults=excluded.adults,children=excluded.children,total_minor=excluded.total_minor,notes=excluded.notes,version=public.reservations.version+1;
 delete from public.reservation_units where reservation_id=rid;
 insert into public.reservation_units(organization_id,property_id,reservation_id,inventory_type_id,unit_id,rate_plan_id,arrival_date,departure_date,guests_count) values(org,prop,rid,type_id,unit,plan,arrival,departure,(command->>'adults')::integer+(command->>'children')::integer);
 insert into public.folios(organization_id,property_id,reservation_id,currency) values(org,prop,rid,currency) on conflict(reservation_id) do nothing;
 select f.id into folio from public.folios f where f.reservation_id=rid;
 if exists(select 1 from public.folio_items i where i.folio_id=folio and i.type='room') then update public.folio_items set unit_amount_minor=subtotal,tax_minor=total-subtotal,total_minor=total,service_date=arrival where folio_id=folio and type='room';else insert into public.folio_items(organization_id,property_id,folio_id,type,description,unit_amount_minor,tax_minor,total_minor,service_date) values(org,prop,folio,'room','Alojamiento',subtotal,total-subtotal,total,arrival);end if;
 perform pms_private.recalculate(prop,least(arrival,coalesce(old.arrival_date,arrival)),greatest(departure,coalesce(old.departure_date,departure)));
 perform pms_private.audit(org,prop,'reservation.save',rid,idempotency_key,jsonb_build_object('status',status,'version',coalesce(old.version,0)+1)||case when agreed is null then '{}'::jsonb else jsonb_build_object('total',total,'message','Precio manual: '||trim(to_char(agreed::numeric/100,'FM999999999990.00'))||' '||currency) end);
 insert into public.outbox_events(organization_id,property_id,type,entity_id) values(org,prop,case when old.id is null then 'reservation.created' else 'reservation.updated' end,rid);
 return pms_private.idempotency_finish(org,idempotency_key,jsonb_build_object('id',rid,'message','Reserva guardada'));
 end $$;

-- Same as 20260922001000; pending and confirmed stays already hold their nights,
-- so arriving and leaving do not depend on the calendar either.
create or replace function public.pms_transition_reservation(command jsonb,idempotency_key text) returns jsonb language plpgsql security definer set search_path='' as $$
 declare org uuid:=(command->>'organizationId')::uuid;prop uuid:=(command->>'propertyId')::uuid;rid uuid:=(command->>'id')::uuid;target text:=command->>'status';r public.reservations;ru public.reservation_units;cached jsonb;begin
 perform pms_private.require_access(org,case when target='cancelled' then 'reservation.cancel' else 'reservation.write' end,prop);cached:=pms_private.idempotency_start(org,idempotency_key,command);if cached is not null then return cached;end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text,0));select * into r from public.reservations where id=rid and property_id=prop and organization_id=org for update;if not found then raise exception 'NOT_FOUND';end if;if r.version<>(command->>'version')::bigint then raise exception 'VERSION_CONFLICT';end if;
 if not (r.status='draft' and target in ('confirmed','cancelled') or r.status='pending' and target in ('confirmed','cancelled','no_show') or r.status='confirmed' and target in ('checked_in','cancelled','no_show') or r.status='checked_in' and target='checked_out') then raise exception 'INVALID_TRANSITION';end if;
 for ru in select * from public.reservation_units where reservation_id=rid loop
  if r.status='draft' and target='confirmed' then perform pms_private.assert_inventory(prop,ru.inventory_type_id,ru.unit_id,r.arrival_date,r.departure_date,rid,ru.guests_count);end if;
  if target='checked_in' and (ru.unit_id is null or exists(select 1 from public.units u where u.id=ru.unit_id and u.housekeeping_status='dirty')) then raise exception 'ROOM_NOT_READY';end if;
  if target='checked_out' then update public.units set housekeeping_status='dirty',version=version+1 where id=ru.unit_id;end if;
 end loop;
 update public.reservations set status=target,version=version+1,cancelled_at=case when target='cancelled' then now() else cancelled_at end where id=rid;
 perform pms_private.recalculate(prop,r.arrival_date,r.departure_date);perform pms_private.audit(org,prop,'reservation.transition',rid,idempotency_key,jsonb_build_object('status',target));
 insert into public.outbox_events(organization_id,property_id,type,entity_id) values(org,prop,case when target='checked_out' then 'checkout.completed' when target='cancelled' then 'reservation.cancelled' else 'reservation.updated' end,rid);
 return pms_private.idempotency_finish(org,idempotency_key,jsonb_build_object('id',rid,'message','Estado actualizado'));end $$;
