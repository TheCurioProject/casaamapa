-- Supabase's API runs with safeupdate: an UPDATE without WHERE is refused, so
-- the installation failed on its admin e-mail line (rolled back whole). Same
-- function, with the WHERE that update needs. Grants carry over.
create or replace function public.amapa_web_bootstrap(owner uuid, owner_email text default null) returns jsonb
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
    (select nullif(lower(trim(s.admin_email)), '') from amapa_legacy.settings s where s.key = 'default'), admin_email) where id $q$;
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
