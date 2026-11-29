-- Security review of 2026-11-24. Nothing here changes what people see; it closes
-- side doors and adds limits. Safe to apply before or after deploying the code
-- that uses it (without it, the server simply does not limit attempts).

-- ---------------------------------------------------------------------------
-- 1. Limits of attempts (sign-in, codes, e-mails…). The server sends keyed
--    hashes, never an address or an IP. Counting is one atomic statement, so
--    sending many requests at once does not get around it.

create table pms_private.throttle(
 key text primary key check (length(key) between 16 and 100),
 hits integer not null,
 until timestamptz not null
);
create index throttle_until on pms_private.throttle(until);
alter table pms_private.throttle enable row level security;
revoke all on pms_private.throttle from public, anon, authenticated;

/** Counts one use of each rule; answers the seconds to wait (0 = go on). */
create function public.pms_service_throttle(rules jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare rule jsonb; row pms_private.throttle; wait integer := 0;
begin
 if jsonb_typeof(rules) is distinct from 'array' or jsonb_array_length(rules) > 6 then raise exception 'INVALID_RULES'; end if;
 -- Same order always: two requests never wait for each other.
 for rule in select r from jsonb_array_elements(rules) r order by r->>'key' loop
  insert into pms_private.throttle as t(key, hits, until)
   values (rule->>'key', 1, now() + make_interval(secs => (rule->>'seconds')::integer))
  on conflict (key) do update set
   hits = case when t.until <= now() then 1 else least(t.hits + 1, 1000000) end,
   until = case when t.until <= now() then excluded.until else t.until end
  returning * into row;
  if row.hits > (rule->>'max')::integer then
   wait := greatest(wait, ceil(extract(epoch from row.until - now()))::integer, 1);
  end if;
 end loop;
 return wait;
end $$;
revoke all on function public.pms_service_throttle(jsonb) from public, anon, authenticated;
grant execute on function public.pms_service_throttle(jsonb) to service_role;

create or replace function public.pms_service_housekeeping() returns void
language sql security definer set search_path = '' as $$
 delete from pms_private.workspace_log where at < now() - interval '26 hours';
 delete from public.idempotency_keys where created_at < now() - interval '30 days';
 delete from public.billing_events where received_at < now() - interval '90 days';
 delete from pms_private.platform_audit where created_at < now() - interval '2 years';
 delete from pms_private.throttle where until < now() - interval '1 hour';
 insert into pms_private.platform_state(key, at) values ('housekeeping', now()) on conflict (key) do update set at = now();
$$;

-- ---------------------------------------------------------------------------
-- 2. Whose account may be deleted after leaving a customer's team. The team
--    page deleted any account left without a workspace: adding someone of
--    CALA's own team and removing them would have deleted their account.

create function public.pms_service_account_removable(person uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select not exists(select 1 from public.organization_members m where m.user_id = person)
  and not exists(select 1 from pms_private.platform_staff s where s.user_id = person);
$$;
revoke all on function public.pms_service_account_removable(uuid) from public, anon, authenticated;
grant execute on function public.pms_service_account_removable(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. A closed session is closed everywhere. Only some functions asked; direct
--    reads and the rest kept answering until the token expired (up to 1 hour).

create or replace function pms_private.can_access(org uuid, perm text, prop uuid default null::uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from public.organization_members m join public.organizations o on o.id=m.organization_id join public.roles r on r.id=m.role_id join public.role_permissions rp on rp.role_id=r.id where m.user_id=auth.uid() and m.organization_id=org and m.status='active' and o.status='active' and (r.organization_id is null or r.organization_id=org) and rp.permission_key=perm and (prop is null or exists(select 1 from public.properties p where p.id=prop and p.organization_id=org) and (m.all_properties or exists(select 1 from public.member_property_scopes ps where ps.organization_id=org and ps.user_id=m.user_id and ps.property_id=prop))))
  and pms_private.session_alive();
$$;

-- ---------------------------------------------------------------------------
-- 4. Inner functions are reached through pms_command only (it checks the
--    session, the subscription and the trash first).

revoke execute on function public.pms_command_before_trash(jsonb, text), public.pms_save_reservation(jsonb, text),
 public.pms_move_reservation(jsonb, text), public.pms_transition_reservation(jsonb, text), public.pms_block_unit(jsonb, text)
 from public, anon, authenticated;

create or replace function public.pms_command(command jsonb, idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare org uuid := nullif(command->>'organizationId', '')::uuid; kind text := coalesce(command->>'type', ''); raw text; target uuid;
begin
 if auth.uid() is null or not pms_private.session_alive() then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 -- The server accepts 128 KB; this is for whoever calls the database directly.
 if length(command::text) > 400000 then raise exception 'COMMAND_TOO_LARGE'; end if;
 if org is not null and kind <> 'workspace.preferences.save'
    and pms_private.can_access(org, 'property.read') and not pms_private.subscription_writable(org) then
  raise exception 'SUBSCRIPTION_INACTIVE';
 end if;
 -- Whoever manages some properties only adds access to those (what the other
 -- person already had stays), and does not manage people of other properties.
 if kind in ('team.invite', 'team.update', 'team.remove') and exists(select 1 from public.organization_members m
   where m.organization_id = org and m.user_id = auth.uid() and not m.all_properties) then
  if kind <> 'team.invite' then
   raw := command->>'id';
   target := (case when position(':' in raw) > 0 then split_part(raw, ':', 2) else raw end)::uuid;
   if exists(select 1 from public.organization_members m where m.organization_id = org and m.user_id = target and not m.all_properties)
    and not exists(select 1 from public.member_property_scopes t join public.member_property_scopes s
     on s.organization_id = t.organization_id and s.property_id = t.property_id and s.user_id = auth.uid()
     where t.organization_id = org and t.user_id = target) then
    raise exception 'SCOPE_ESCALATION' using errcode = '42501';
   end if;
  end if;
  if kind <> 'team.remove' and not exists(select 1 from public.organization_members m where m.organization_id = org and m.user_id = target and m.all_properties)
   and (jsonb_typeof(command->'propertyIds') is distinct from 'array' or jsonb_array_length(command->'propertyIds') = 0
    or exists(select 1 from jsonb_array_elements_text(command->'propertyIds') x where not exists(select 1 from public.member_property_scopes s
     where s.organization_id = org and s.user_id in (auth.uid(), target) and s.property_id::text = x))) then
   raise exception 'SCOPE_ESCALATION' using errcode = '42501';
  end if;
 end if;
 return public.pms_command_before_subscription(command, idempotency_key);
end $$;

-- A unit of another customer (or property) is refused before looking at anything.
create or replace function public.pms_block_unit(command jsonb, idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
 declare org uuid:=(command->>'organizationId')::uuid;prop uuid:=(command->>'propertyId')::uuid;unit uuid:=(command->>'unitId')::uuid;arrival date:=(command->>'arrival')::date;departure date:=(command->>'departure')::date;bid uuid:=gen_random_uuid();cached jsonb;held record;begin
 perform pms_private.require_access(org,'inventory.write',prop);cached:=pms_private.idempotency_start(org,idempotency_key,command);if cached is not null then return cached;end if;perform pg_advisory_xact_lock(hashtextextended(prop::text,0));
 if not exists(select 1 from public.units u where u.id=unit and u.organization_id=org and u.property_id=prop) then raise exception 'INVALID_UNIT';end if;
 if exists(select 1 from public.reservation_units ru join public.reservations r on r.id=ru.reservation_id where ru.organization_id=org and ru.property_id=prop and r.status in ('pending','confirmed','checked_in','checked_out') and ru.arrival_date<departure and ru.departure_date>arrival and pms_private.units_conflict(unit,ru.unit_id)) then raise exception 'BLOCK_CONFLICT';end if;
 insert into public.inventory_blocks(id,organization_id,property_id,unit_id,start_date,end_date,reason) values(bid,org,prop,unit,arrival,departure,command->>'reason');for held in select ru.*,r.adults+r.children as people from public.reservation_units ru join public.reservations r on r.id=ru.reservation_id where r.property_id=prop and ru.unit_id is null and r.status in ('pending','confirmed','checked_in','checked_out') and ru.arrival_date<departure and ru.departure_date>arrival loop perform pms_private.assert_inventory(prop,held.inventory_type_id,null,held.arrival_date,held.departure_date,held.reservation_id,held.people);end loop;perform pms_private.recalculate(prop,arrival,departure);perform pms_private.audit(org,prop,'block.create',bid,idempotency_key);insert into public.outbox_events(organization_id,property_id,type,entity_id) values(org,prop,'inventory.changed',bid);return pms_private.idempotency_finish(org,idempotency_key,jsonb_build_object('id',bid,'message','Unidad bloqueada'));end $$;

-- ---------------------------------------------------------------------------
-- 5. Notifications: gone with the membership, and with a ceiling.

drop policy notifications_own on public.notifications;
create policy notifications_own on public.notifications for select to authenticated
 using (user_id = auth.uid() and pms_private.can_access(organization_id, 'property.read', property_id));

create function pms_private.member_left() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 delete from public.push_subscriptions where organization_id = old.organization_id and user_id = old.user_id;
 delete from public.notifications where organization_id = old.organization_id and user_id = old.user_id;
 return old;
end $$;
revoke all on function pms_private.member_left() from public, anon, authenticated;
create trigger member_left after delete on public.organization_members
 for each row execute function pms_private.member_left();

create or replace function public.pms_notifications(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid:=auth.uid();act text:=command->>'action';org uuid:=nullif(command->>'organizationId','')::uuid;items jsonb;begin
 if me is null or not pms_private.session_alive() then raise exception 'FORBIDDEN' using errcode='42501';end if;
 if org is null or not exists(select 1 from public.organization_members m join public.organizations o on o.id=m.organization_id and o.status='active'
   where m.organization_id=org and m.user_id=me and m.status='active') then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 if act='list' then
  select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'kind',n.kind,'title',n.title,'body',n.body,'url',n.url,'propertyId',n.property_id,
   'createdAt',n.created_at,'read',n.read_at is not null) order by n.created_at desc),'[]'::jsonb) into items
  from (select * from public.notifications x where x.user_id=me and x.organization_id=org order by x.created_at desc limit 60) n;
  return jsonb_build_object('items',items,
   'unread',(select count(*) from public.notifications x where x.user_id=me and x.organization_id=org and x.read_at is null),
   'devices',(select count(*) from public.push_subscriptions s where s.user_id=me and s.organization_id=org));
 elsif act='read' then
  update public.notifications x set read_at=now() where x.user_id=me and x.organization_id=org and x.read_at is null
   and (command->'ids' is null or x.id in (select v::uuid from jsonb_array_elements_text(command->'ids') v));
  return jsonb_build_object('ok',true);
 elsif act='subscribe' then
  insert into public.push_subscriptions(user_id,organization_id,endpoint,p256dh,auth,user_agent)
  values(me,org,command->>'endpoint',command->>'p256dh',command->>'auth',left(command->>'userAgent',300))
  on conflict(endpoint) do update set user_id=excluded.user_id,organization_id=excluded.organization_id,
   p256dh=excluded.p256dh,auth=excluded.auth,user_agent=excluded.user_agent;
  -- Ten devices per person; the oldest leave.
  delete from public.push_subscriptions s where s.user_id=me and s.organization_id=org and s.endpoint<>command->>'endpoint' and s.id not in (
   select k.id from public.push_subscriptions k where k.user_id=me and k.organization_id=org and k.endpoint<>command->>'endpoint' order by k.created_at desc limit 9);
  return jsonb_build_object('ok',true);
 elsif act='unsubscribe' then
  delete from public.push_subscriptions s where s.endpoint=command->>'endpoint' and s.user_id=me;
  return jsonb_build_object('ok',true);
 elsif act='test' then
  if (select count(*) from public.notifications x where x.user_id=me and x.kind='test' and x.created_at>now()-interval '1 hour')>=10 then
   return jsonb_build_object('ok',true);
  end if;
  insert into public.notifications(organization_id,user_id,kind,title,body,url,dedupe_key)
  values(org,me,'test','Notificaciones activadas','Así llegarán los avisos de CALA a este dispositivo.','/admin/inicio/','test:'||gen_random_uuid());
  return jsonb_build_object('ok',true);
 end if;
 raise exception 'INVALID_ACTION';
end $$;

-- ---------------------------------------------------------------------------
-- 6. Scheduled guest e-mails: one customer can neither use up everybody's
--    daily e-mails nor hold the queue. Trial: 100 a day; paying: 600.

create function pms_private.guest_mail_allowed(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select (select count(*) from public.guest_mail_deliveries d where d.organization_id = org
   and d.status in ('sending', 'sent') and d.created_at > now() - interval '24 hours')
  < coalesce((select case when s.status = 'trialing' then 100 else 600 end
    from public.organization_subscriptions s where s.organization_id = org), 2147483647);
$$;
revoke all on function pms_private.guest_mail_allowed(uuid) from public, anon, authenticated;
create index if not exists guest_mail_deliveries_org on public.guest_mail_deliveries(organization_id, created_at desc);

create or replace function public.pms_service_guest_mail_claim(max_items integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claimed jsonb; claimed_ids uuid[];
begin
 update public.guest_mail_deliveries set status='failed',failure='El envío se interrumpió. Revisa con el huésped antes de reenviarlo.'
  where status='sending' and created_at<now()-interval '10 minutes';
 with ready as (
  select s.*, row_number() over (partition by s.organization_id order by s.due_at) turn
  from pms_private.guest_mail_schedule(null,now()-interval '24 hours',now()) s
  where not exists(select 1 from public.guest_mail_deliveries d where d.template_id=s.template_id and d.reservation_id=s.reservation_id and d.kind='auto')
   and pms_private.subscription_writable(s.organization_id)
 ), due as (
  -- In turns: the first of every customer, then the second…
  select r.* from ready r
  where r.organization_id in (select q.organization_id from (select distinct organization_id from ready) q where pms_private.guest_mail_allowed(q.organization_id))
  order by r.turn, r.due_at limit greatest(1,least(coalesce(max_items,20),50))
 ), ins as (
  insert into public.guest_mail_deliveries(organization_id,property_id,template_id,reservation_id,kind,status,recipient,subject,due_at)
  select d.organization_id,d.property_id,d.template_id,d.reservation_id,'auto','sending',d.recipient,
   left((select t.subject from public.message_templates t where t.id=d.template_id),300),d.due_at from due d
  on conflict(template_id,reservation_id) where kind='auto' do nothing
  returning id
 ) select coalesce(array_agg(ins.id),'{}') into claimed_ids from ins;
 select coalesce(jsonb_agg(p || jsonb_build_object('replyTo', public.pms_service_guest_mail_reply_to((p->>'propertyId')::uuid))),'[]'::jsonb)
  into claimed from (select pms_private.guest_mail_payload(x) p from unnest(claimed_ids) x) q;
 return claimed;
end $$;

-- Attachments keep to the kinds of file CALA offers, also when the database is
-- called directly (existing rows are not checked again).
alter table public.message_documents add constraint message_documents_kind check (content_type in (
 'application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
 'text/plain','text/calendar','image/jpeg','image/png','image/webp','image/gif')) not valid;

-- ---------------------------------------------------------------------------
-- 7. Second lock on private tables (nobody but the functions' owner reaches
--    them), and safer defaults for whatever comes next.

do $$ declare t text; begin
 for t in select c.relname from pg_catalog.pg_class c where c.relnamespace = 'pms_private'::regnamespace and c.relkind = 'r' and not c.relrowsecurity loop
  execute format('alter table pms_private.%I enable row level security', t);
  execute format('revoke all on pms_private.%I from public, anon, authenticated', t);
 end loop;
end $$;
-- (a schema's defaults cannot take away the built-in one for PUBLIC: that one is global)
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
