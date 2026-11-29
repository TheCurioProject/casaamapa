-- CALA light: the panel works within the free plans of Cloudflare and Supabase.
--
-- Before: every open tab made Postgres hash EVERY row of the workspace each 15
-- seconds, and each change downloaded every table again in ~38 requests.
-- Now: triggers write down which rows changed (pms_private.workspace_log) and
-- one call, pms_sync, returns only what changed since the browser's cursor.
--
-- The cursor is a Postgres snapshot (pg_current_snapshot): a change is "new"
-- when its transaction is visible now and was not visible in the cursor. That
-- is exact even when transactions commit out of order, so nothing is missed.

-- ---------------------------------------------------------------------------
-- 1. Change log

create table pms_private.workspace_log(
 organization_id uuid not null,
 xid xid8 not null default pg_current_xact_id(),
 tbl text not null,
 ids uuid[],                       -- null = reload the whole table
 at timestamptz not null default now(),
 primary key(organization_id, xid, tbl)
);
create index workspace_log_at on pms_private.workspace_log(at);
alter table pms_private.workspace_log enable row level security;
revoke all on pms_private.workspace_log from public, anon, authenticated;

-- One row per transaction, organization and table: ON CONFLICT can only meet
-- the transaction's own row, so writers never wait for each other.
create function pms_private.log_rows(org uuid, name text, changed uuid[]) returns void
language sql security definer set search_path = '' as $$
 insert into pms_private.workspace_log as l(organization_id, tbl, ids)
 values(org, name, case when cardinality(changed) > 400 then null else changed end)
 on conflict(organization_id, xid, tbl) do update set ids =
  case when l.ids is null or excluded.ids is null or cardinality(l.ids) + cardinality(excluded.ids) > 400
   then null else l.ids || excluded.ids end;
$$;

/** Statement trigger. Arguments: key column ('' = reload the whole table) and the
    table it is written down as (a stay's room travels inside the stay). */
create function pms_private.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 execute format(
  'select pms_private.log_rows(c.organization_id,%L,%s) from changed c where c.organization_id is not null group by c.organization_id',
  tg_argv[1],
  case when tg_argv[0] = '' then 'null::uuid[]' else format('array_agg(distinct c.%I)', tg_argv[0]) end);
 return null;
end $$;
create function pms_private.log_organization() returns trigger
language plpgsql security definer set search_path = '' as $$
begin perform pms_private.log_rows(c.id, 'organizations', null) from changed c; return null; end $$;
create function pms_private.log_attributes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 perform pms_private.log_rows(u.organization_id, 'unit_attributes', null)
  from (select distinct un.organization_id from changed c join public.units un on un.id = c.unit_id) u;
 return null;
end $$;

do $$
declare t text; key text; ev text; fn text;
begin
 for t, key in select * from (values
  -- big tables travel row by row
  ('guests','id'),('reservations','id'),('reservation_units','reservation_id'),('inventory_blocks','id'),
  ('folio_items','id'),('payments','id'),('tasks','id'),
  ('conversations','id'),('message_entries','id'),('audit_logs','id'),
  -- small ones travel whole, and only when they change
  ('properties',''),('property_settings',''),('inventory_types',''),('units',''),('rate_plans',''),('rate_day',''),
  ('channel_connections',''),('channel_mappings',''),('jobs',''),('automation_rules',''),('message_templates',''),
  ('market_observations',''),('workspace_preferences',''),('onboarding_drafts',''),('reservation_trash',''),
  ('organization_members',''),('member_property_scopes',''),('organization_subscriptions',''),
  ('organizations','*'),('unit_attributes','*')) v(a,b)
 loop
  fn := case t when 'organizations' then 'log_organization()' when 'unit_attributes' then 'log_attributes()'
        else format('log_change(%L,%L)', key, case t when 'reservation_units' then 'reservations' else t end) end;
  foreach ev in array array['insert','update','delete'] loop
   execute format('create trigger cala_log_%s after %s on public.%I referencing %s table as changed for each statement execute function pms_private.%s',
    ev, ev, t, case ev when 'delete' then 'old' else 'new' end, fn);
  end loop;
 end loop;
end $$;

create index if not exists audit_org_property_date on public.audit_logs(organization_id, property_id, created_at desc);
create index if not exists audit_entity on public.audit_logs(organization_id, entity_id, created_at desc);
create index if not exists notifications_member on public.notifications(user_id, organization_id, created_at desc);
create index if not exists reservation_units_reservation on public.reservation_units(reservation_id);
create index if not exists folio_items_folio on public.folio_items(folio_id);

-- ---------------------------------------------------------------------------
-- 2. Who is asking (one call instead of getUser + members + organizations)

/** False once the person signed out or was banned (the JWT alone lives up to an hour). */
create function pms_private.session_alive() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare sid text := auth.jwt()->>'session_id'; ok boolean;
begin
 if sid is null or to_regclass('auth.sessions') is null then return true; end if;
 begin
  execute 'select exists(select 1 from auth.sessions s where s.id = $1 and s.user_id = $2)' into ok using sid::uuid, auth.uid();
 exception when insufficient_privilege or invalid_text_representation then return true;
 end;
 return ok;
end $$;

/** The member's workspace: the requested one, or the oldest when none is asked. */
create function public.pms_context(org uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare m record;
begin
 if auth.uid() is null or not pms_private.session_alive() then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 select om.organization_id, om.role_id, om.all_properties, r.key role_key into m
  from public.organization_members om
  join public.organizations o on o.id = om.organization_id and o.status = 'active'
  join public.roles r on r.id = om.role_id and (r.organization_id is null or r.organization_id = om.organization_id)
  where om.user_id = auth.uid() and om.status = 'active' and (org is null or om.organization_id = org)
  order by om.joined_at, om.organization_id limit 1;
 if m.organization_id is null then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
 return jsonb_build_object('userId', auth.uid(), 'email', auth.jwt()->>'email',
  'metadata', coalesce(auth.jwt()->'user_metadata', '{}'::jsonb),
  'organizationId', m.organization_id, 'roleId', m.role_id, 'roleKey', m.role_key,
  'allProperties', m.all_properties, 'writable', pms_private.subscription_writable(m.organization_id));
end $$;

-- ---------------------------------------------------------------------------
-- 3. pms_sync
--
-- Each row: table, permissions needed, key column for row-level changes and the
-- query. The conditions are the tables' RLS policies resolved ONCE (permissions
-- and properties of the member) instead of per row; a test compares both for
-- every role. $1 organization · $2 allowed properties · $3 user · $4 changed
-- ids (null = all) · $5 permissions · $6 sees every property

create function pms_private.sync_spec()
returns table(name text, perms text[], key text, sql text) language sql immutable set search_path = '' as $$
 values
 ('organizations', array['property.read'], '', 'select x.id,x.name,x.default_currency,x.default_timezone from public.organizations x where x.id=$1'),
 ('organization_subscriptions', array['property.read'], '', 'select x.plan_key,x.status,x.trial_ends_at,x.current_period_end,x.cancel_at_period_end,x.stripe_customer_id is not null has_customer,x.stripe_subscription_id is not null has_subscription from public.organization_subscriptions x where x.organization_id=$1'),
 ('properties', array['property.read'], '', 'select x.id,x.organization_id,x.name,x.concept,x.timezone,x.currency,x.country_code,x.city,x.address,x.onboarding_state,x.version from public.properties x where x.organization_id=$1 and x.id=any($2)'),
 ('property_settings', array['property.read'], '', 'select x.property_id,x.check_in_from,x.check_out_until,x.policy,x.tax_bps,x.allowed_overbooking,x.settings_json from public.property_settings x where x.organization_id=$1 and x.property_id=any($2)'),
 ('inventory_types', array['property.read'], '', 'select x.id,x.property_id,x.name,x.sell_mode,x.max_occupancy,x.base_rate_minor,x.active from public.inventory_types x where x.organization_id=$1 and x.property_id=any($2)'),
 ('units', array['property.read'], '', 'select x.id,x.property_id,x.inventory_type_id,x.name,x.parent_unit_id,x.active,x.housekeeping_status,x.version from public.units x where x.organization_id=$1 and x.property_id=any($2)'),
 ('unit_attributes', array['property.read'], '', 'select x.unit_id,x.key,x.value_json from public.unit_attributes x join public.units u on u.id=x.unit_id where u.organization_id=$1 and u.property_id=any($2)'),
 ('guests', array['guest.pii.read'], 'id', 'select x.id,x.first_name,x.last_name,x.email,x.phone_e164,x.country_code,x.notes,x.version,x.company,x.address,x.city,x.region,x.postal_code,x.language from public.guests x where x.organization_id=$1 and ($6 or x.created_by=$3 or exists(select 1 from public.reservations r where r.organization_id=$1 and r.guest_id=x.id and r.property_id=any($2)))'),
 ('reservations', array['reservation.read'], 'id', 'select x.id,x.property_id,x.guest_id,x.confirmation_code,x.arrival_date,x.departure_date,x.adults,x.children,x.status,x.source,x.currency,x.version,x.booked_at,case when ''guest.pii.read''=any($5) then x.notes else '''' end notes,ru.inventory_type_id,ru.unit_id,ru.rate_plan_id from public.reservations x left join lateral (select u.inventory_type_id,u.unit_id,u.rate_plan_id from public.reservation_units u where u.reservation_id=x.id order by u.id limit 1) ru on true where x.organization_id=$1 and x.property_id=any($2)'),
 ('reservation_trash', array['reservation.read'], '', 'select x.reservation_id,x.organization_id,x.property_id,x.previous_status,x.deleted_at,x.purge_after,x.deleted_by from public.reservation_trash x where x.organization_id=$1 and x.property_id=any($2)'),
 ('inventory_blocks', array['property.read'], 'id', 'select x.id,x.property_id,x.unit_id,x.start_date,x.end_date,x.reason,x.status from public.inventory_blocks x where x.organization_id=$1 and x.property_id=any($2)'),
 ('rate_plans', array['property.read'], '', 'select x.id,x.property_id,x.name,x.active from public.rate_plans x where x.organization_id=$1 and x.property_id=any($2)'),
 -- a year of prices: grouped per type and plan, ~15× smaller than plain rows
 ('rate_day', array['property.read'], '', 'select x.property_id,x.inventory_type_id,x.rate_plan_id,json_agg(json_build_array(x.stay_date,x.amount_minor,x.min_stay,x.max_stay,x.closed::int+2*x.cta::int+4*x.ctd::int,x.version) order by x.stay_date) days from public.rate_day x where x.organization_id=$1 and x.property_id=any($2) group by 1,2,3'),
 ('folio_items', array['finance.read'], 'id', 'select x.id,x.property_id,f.reservation_id,x.type,x.description,x.total_minor,x.created_at from public.folio_items x join public.folios f on f.id=x.folio_id where x.organization_id=$1 and x.property_id=any($2)'),
 ('payments', array['finance.read'], 'id', 'select x.id,x.property_id,x.reservation_id,x.provider,x.provider_payment_id,x.amount_minor,x.status,x.method_type,x.received_at,x.concept,x.note from public.payments x where x.organization_id=$1 and x.property_id=any($2)'),
 ('tasks', array['property.read'], 'id', 'select x.id,x.property_id,x.unit_id,x.kind,x.title,x.status,x.priority,x.assignee_id,x.version from public.tasks x where x.organization_id=$1 and x.property_id=any($2)'),
 ('channel_connections', array['channel.manage'], '', 'select x.id,x.property_id,x.provider,x.name,x.status,x.sync_mode,x.field_ownership,x.last_sync,x.last_error_code,x.version from public.channel_connections x where x.organization_id=$1 and x.property_id=any($2)'),
 ('channel_mappings', array['channel.manage'], '', 'select x.id,x.connection_id,x.inventory_type_id,x.rate_plan_id,x.external_id from public.channel_mappings x where x.organization_id=$1 and x.property_id=any($2)'),
 ('jobs', array['property.read'], '', 'select * from (select x.* from public.jobs x where x.organization_id=$1 and x.property_id=any($2) and (case x.type when ''migration'' then ''migration.manage'' when ''channel_sync'' then ''channel.manage'' when ''report'' then ''report.read'' when ''payment'' then ''finance.write'' else ''automation.write'' end)=any($5) order by x.created_at desc limit 200) x'),
 ('audit_logs', array['audit.read'], 'id', 'select x.id,x.organization_id,x.property_id,x.actor_id,x.action,x.entity_id,x.request_id,x.created_at,x.after_json from (select a.* from unnest($2) p(id) cross join lateral (select * from public.audit_logs l where l.organization_id=$1 and l.property_id=p.id order by l.created_at desc limit 40) a union all (select * from public.audit_logs l where l.organization_id=$1 and l.property_id is null order by l.created_at desc limit 40)) x where true'),
 ('automation_rules', array['automation.write'], '', 'select x.id,x.property_id,x.name,x.trigger,x.action,x.enabled,x.notify_roles,x.only_if_pending,x.task_title,x.task_kind,x.assignee_id from public.automation_rules x where x.organization_id=$1 and x.property_id=any($2)'),
 ('onboarding_drafts', array['property.write'], '', 'select x.id,x.organization_id,x.user_id,x.step,x.data,x.updated_at from public.onboarding_drafts x where x.organization_id=$1 and x.user_id=$3'),
 ('conversations', array['message.read','guest.pii.read'], 'id', 'select x.id,x.property_id,x.reservation_id,x.status,x.assignee_id,x.version,x.updated_at from public.conversations x where x.organization_id=$1 and x.property_id=any($2)'),
 ('message_entries', array['message.read','guest.pii.read'], 'id', 'select x.id,x.property_id,x.reservation_id,x.direction,x.status,x.subject,x.body,x.scheduled_at,x.failure_code,x.author_id,x.created_at,x.version from public.message_entries x where x.organization_id=$1 and x.property_id=any($2)'),
 ('message_templates', array['message.read'], '', 'select x.id,x.property_id,x.name,x.locale,x.subject,x.body,x.trigger,x.offset_days,x.version,x.auto_send,x.send_time,x.buttons,x.document_ids from public.message_templates x where x.organization_id=$1 and x.property_id=any($2)'),
 ('market_observations', array['report.read'], '', 'select x.id,x.property_id,x.stay_date,x.observed_on,x.source,x.market,x.currency,x.adr_minor,x.occupancy_bps,x.sample_size from public.market_observations x where x.organization_id=$1 and x.property_id=any($2)'),
 ('workspace_preferences', array['property.read'], '', 'select x.id,x.organization_id,x.user_id,x.preferences,x.version,x.updated_at from public.workspace_preferences x where x.organization_id=$1 and x.user_id=$3');
$$;

create function public.pms_sync(org uuid default null, cursor text default null, fingerprint text default null)
returns json language plpgsql stable security definer set search_path = '' as $$
declare
 me uuid := auth.uid(); m record; perms text[]; props uuid[]; mark text; now_snap pg_snapshot := pg_current_snapshot();
 old pg_snapshot; complete boolean := true; changed jsonb := '{}'; spec record; entry record; ids uuid[]; part json; parts text[] := '{}';
 bell text;
begin
 if me is null or not pms_private.session_alive() then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 select om.organization_id, om.role_id, om.all_properties, r.key role_key into m
  from public.organization_members om
  join public.organizations o on o.id = om.organization_id and o.status = 'active'
  join public.roles r on r.id = om.role_id and (r.organization_id is null or r.organization_id = om.organization_id)
  where om.user_id = me and om.status = 'active' and (org is null or om.organization_id = org)
  order by om.joined_at, om.organization_id limit 1;
 select coalesce(array_agg(rp.permission_key order by rp.permission_key), '{}') into perms
  from public.role_permissions rp where rp.role_id = m.role_id;
 if m.organization_id is null or not 'property.read' = any(perms) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
 select coalesce(array_agg(p.id order by p.id), '{}') into props from public.properties p
  where p.organization_id = m.organization_id and (m.all_properties or exists(
   select 1 from public.member_property_scopes s where s.organization_id = m.organization_id and s.user_id = me and s.property_id = p.id));
 -- Another role or other properties: everything is sent again.
 mark := md5(concat_ws('|', m.organization_id, me, m.role_id, m.all_properties, array_to_string(perms, ','), array_to_string(props, ',')));

 if cursor is not null and fingerprint = mark and cursor ~ '^\d+:\d+:[\d,]*@\d+$' then
  begin old := split_part(cursor, '@', 1)::pg_snapshot; exception when others then old := null; end;
  -- Usable while the log still covers it (and it belongs to this database).
  if old is not null and split_part(cursor, '@', 2)::bigint > extract(epoch from now() - interval '20 hours')
     and pg_snapshot_xmax(old) <= pg_snapshot_xmax(now_snap) then
   complete := false;
   for entry in
    select l.tbl, bool_or(l.ids is null) whole, l2.ids from pms_private.workspace_log l
    left join lateral (select array_agg(distinct i) ids from pms_private.workspace_log k, unnest(k.ids) i
      where k.organization_id = m.organization_id and k.tbl = l.tbl and k.xid >= pg_snapshot_xmin(old)
       and pg_visible_in_snapshot(k.xid, now_snap) and not pg_visible_in_snapshot(k.xid, old)) l2 on true
    where l.organization_id = m.organization_id and l.xid >= pg_snapshot_xmin(old)
     and pg_visible_in_snapshot(l.xid, now_snap) and not pg_visible_in_snapshot(l.xid, old)
    group by l.tbl, l2.ids
   loop
    changed := changed || jsonb_build_object(entry.tbl, case when entry.whole or cardinality(entry.ids) > 400 then 'null'::jsonb else to_jsonb(entry.ids) end);
   end loop;
   -- A scoped member sees a guest because of a stay: new stays can reveal guests.
   if not m.all_properties and changed ? 'reservations' then changed := changed || '{"guests":null}'; end if;
  end if;
 end if;

 for spec in select * from pms_private.sync_spec() loop
  if not complete and not changed ? spec.name then continue; end if;
  ids := null;
  if not complete and spec.key <> '' and jsonb_typeof(changed->spec.name) = 'array' then
   ids := array(select v::uuid from jsonb_array_elements_text(changed->spec.name) v);
  end if;
  if not spec.perms <@ perms then
   part := '[]';
  else
   execute 'select coalesce(json_agg(q),''[]''::json) from (' || spec.sql
    || case when spec.key <> '' then format(' and ($4 is null or x.%I=any($4))', spec.key) else '' end || ') q'
    into part using m.organization_id, props, me, ids, perms, m.all_properties;
  end if;
  parts := parts || (to_json(spec.name)::text || ':{' || case when ids is not null then '"ids":' || to_json(ids)::text || ',' else '' end || '"rows":' || part::text || '}');
 end loop;
 if complete or changed ?| array['organization_members', 'member_property_scopes'] then
  parts := parts || ('"team":{"rows":' || public.pms_team(m.organization_id)::text || '}');
 end if;

 select count(*) filter (where n.read_at is null)::text || ':' || coalesce(extract(epoch from max(n.created_at))::bigint, 0)
  into bell from public.notifications n where n.user_id = me and n.organization_id = m.organization_id;
 return json_build_object(
  'organizationId', m.organization_id, 'full', complete, 'fingerprint', mark,
  'cursor', now_snap::text || '@' || extract(epoch from now())::bigint,
  'writable', pms_private.subscription_writable(m.organization_id), 'bell', bell, 'role', m.role_key,
  'user', json_build_object('id', me, 'email', auth.jwt()->>'email', 'metadata', coalesce(auth.jwt()->'user_metadata', '{}'::jsonb)),
  'tables', ('{' || array_to_string(parts, ',') || '}')::json);
end $$;

/** "Actividad de esta estancia": read when a stay is opened, not with the workspace. */
create function public.pms_entity_audits(org uuid, entity uuid) returns json
language sql stable security definer set search_path = '' as $$
 select coalesce(json_agg(q), '[]'::json) from (
  select a.id, a.property_id, a.actor_id, a.action, a.entity_id, a.request_id, a.created_at, a.after_json
  from public.audit_logs a where a.organization_id = org and a.entity_id = entity
   and pms_private.can_access(org, 'audit.read', a.property_id)
  order by a.created_at desc limit 6) q;
$$;

-- The hash of the whole workspace is gone: nothing may trigger it again.
drop function public.pms_workspace_stamp(uuid);

-- ---------------------------------------------------------------------------
-- 4. Subscription rules

alter table public.organization_subscriptions add column past_due_since timestamptz;
-- Renewing moves current_period_end a month ahead BEFORE the card is charged,
-- so the 7 days count from the first failed charge.
create or replace function pms_private.subscription_writable(org uuid)
returns boolean language sql stable security definer set search_path = '' as $$
 select coalesce((
  select case s.status
   when 'active' then true
   -- one day of margin for Stripe's own trial to become a paid period
   when 'trialing' then coalesce(s.trial_ends_at, now()) + case when s.stripe_subscription_id is null then interval '0' else interval '1 day' end > now()
   when 'past_due' then coalesce(s.past_due_since, s.updated_at) + interval '7 days' > now()
   -- "canceled" means it already ended (cancelling keeps it active until then)
   else false end
  from public.organization_subscriptions s where s.organization_id = org
 ), true);
$$;
create function pms_private.track_past_due() returns trigger language plpgsql set search_path = '' as $$
begin
 if new.status <> 'past_due' then new.past_due_since := null;
 elsif tg_op = 'INSERT' or old.status <> 'past_due' then new.past_due_since := now();
 else new.past_due_since := old.past_due_since; end if;
 return new;
end $$;
create trigger track_past_due before insert or update on public.organization_subscriptions
 for each row execute function pms_private.track_past_due();

-- Every panel command passes here: no command of a lapsed workspace gets through,
-- whatever permission it asks for. Personal preferences stay available.
alter function public.pms_command(jsonb, text) rename to pms_command_before_subscription;
revoke all on function public.pms_command_before_subscription(jsonb, text) from public, anon, authenticated;
create function public.pms_command(command jsonb, idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare org uuid := nullif(command->>'organizationId', '')::uuid;
begin
 if auth.uid() is null or not pms_private.session_alive() then raise exception 'UNAUTHORIZED' using errcode = '42501'; end if;
 if org is not null and coalesce(command->>'type', '') <> 'workspace.preferences.save'
    and pms_private.can_access(org, 'property.read') and not pms_private.subscription_writable(org) then
  raise exception 'SUBSCRIPTION_INACTIVE';
 end if;
 return public.pms_command_before_subscription(command, idempotency_key);
end $$;
revoke all on function public.pms_command(jsonb, text) from public, anon;
grant execute on function public.pms_command(jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Scheduled work: small batches several cron jobs can share

alter table public.calendar_links add column claimed_at timestamptz, add column content_hash text, add column applied_at timestamptz;
create index if not exists calendar_links_due on public.calendar_links(last_sync_at nulls first);
create index if not exists ical_events_calendar on public.ical_events(source_calendar);

/** Next calendars to read. Parallel cron jobs never take the same one. */
create function public.pms_service_calendar_claim(max_items integer, every_seconds integer default 300) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare picked jsonb;
begin
 with due as (
  select l.id from public.calendar_links l
  where (l.last_sync_at is null or l.last_sync_at < now() - make_interval(secs => every_seconds))
   and (l.claimed_at is null or l.claimed_at < now() - interval '2 minutes')
   and pms_private.subscription_writable(l.organization_id)
  order by l.last_sync_at nulls first limit greatest(1, least(coalesce(max_items, 10), 40))
  for update of l skip locked
 ), taken as (
  update public.calendar_links l set claimed_at = now() from due where due.id = l.id returning l.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'url', t.url, 'hash',
   -- unchanged feeds are skipped, but re-applied hourly and after a conflict
   case when t.status = 'ok' and t.conflict_count = 0 and t.applied_at > now() - interval '1 hour' then t.content_hash end)), '[]'::jsonb)
  into picked from taken t;
 return picked;
end $$;

/** Records a whole batch in one call. items: [{id, unchanged | events, hash | failure}] */
create function public.pms_service_calendar_apply_batch(items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare item jsonb; r jsonb; ok integer := 0; failed integer := 0; same integer := 0;
begin
 for item in select * from jsonb_array_elements(items) loop
  begin
   if coalesce((item->>'unchanged')::boolean, false) then
    update public.calendar_links set last_sync_at = now(), claimed_at = null where id = (item->>'id')::uuid;
    same := same + 1; continue;
   end if;
   r := public.pms_service_calendar_apply((item->>'id')::uuid, coalesce(item->'events', '[]'::jsonb), item->>'failure');
   update public.calendar_links set claimed_at = null,
     content_hash = case when coalesce((r->>'ok')::boolean, false) then item->>'hash' else null end,
     applied_at = case when coalesce((r->>'ok')::boolean, false) then now() else applied_at end
    where id = (item->>'id')::uuid;
   if coalesce((r->>'ok')::boolean, false) then ok := ok + 1; else failed := failed + 1; end if;
  exception when others then
   -- one bad calendar never stops the rest; it goes to the end of the queue
   update public.calendar_links set claimed_at = null, last_sync_at = now(), status = 'error',
     last_error = 'No pudimos guardar el calendario. Se intentará de nuevo.' where id = (item->>'id')::uuid;
   failed := failed + 1;
  end;
 end loop;
 return jsonb_build_object('applied', ok, 'unchanged', same, 'failed', failed);
end $$;

/** Where replies of a property's guests go: its mailbox, else the workspace owner. */
create or replace function public.pms_service_guest_mail_reply_to(prop uuid) returns text
language sql stable security definer set search_path = '' as $$
 select coalesce(
  (select s.email from pms_private.mail_senders s where s.property_id = prop),
  (select s.billing_email from public.properties p join public.organization_subscriptions s on s.organization_id = p.organization_id where p.id = prop)) $$;

-- Lapsed workspaces stop sending automatic e-mail and replies; nothing is lost:
-- what is still due goes out if the plan is activated within 24 hours.
create or replace function public.pms_service_guest_mail_claim(max_items integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claimed jsonb; claimed_ids uuid[];
begin
 update public.guest_mail_deliveries set status='failed',failure='El envío se interrumpió. Revisa con el huésped antes de reenviarlo.'
  where status='sending' and created_at<now()-interval '10 minutes';
 with due as (
  select s.* from pms_private.guest_mail_schedule(null,now()-interval '24 hours',now()) s
  where not exists(select 1 from public.guest_mail_deliveries d where d.template_id=s.template_id and d.reservation_id=s.reservation_id and d.kind='auto')
   and pms_private.subscription_writable(s.organization_id)
  order by s.due_at limit greatest(1,least(coalesce(max_items,20),50))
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

/** Sign-up and invitations: one lookup instead of paging through every account. */
create function public.pms_service_user_by_email(address text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare found uuid;
begin
 execute 'select id from auth.users where lower(email) = lower($1) order by created_at limit 1' into found using address;
 return found;
end $$;

/** Keeps the free database small: old log rows and one-time keys. */
create function public.pms_service_housekeeping() returns void
language sql security definer set search_path = '' as $$
 delete from pms_private.workspace_log where at < now() - interval '26 hours';
 delete from public.idempotency_keys where created_at < now() - interval '30 days';
 delete from public.billing_events where received_at < now() - interval '90 days';
$$;

-- The receiving domain is one setting for the whole platform: only a workspace
-- of the operator (without a subscription) may touch it.
create function public.pms_platform_operator(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select pms_private.can_access(org, 'team.manage')
  and not exists(select 1 from public.organization_subscriptions s where s.organization_id = org);
$$;

-- ---------------------------------------------------------------------------
-- Grants

do $$ declare fn text; begin
 for fn in select unnest(array['pms_context(uuid)','pms_sync(uuid,text,text)','pms_entity_audits(uuid,uuid)','pms_platform_operator(uuid)']) loop
  execute format('revoke all on function public.%s from public,anon', fn);
  execute format('grant execute on function public.%s to authenticated', fn);
 end loop;
 for fn in select unnest(array['pms_service_calendar_claim(integer,integer)','pms_service_calendar_apply_batch(jsonb)','pms_service_user_by_email(text)','pms_service_housekeeping()','pms_service_guest_mail_reply_to(uuid)','pms_service_guest_mail_claim(integer)']) loop
  execute format('revoke all on function public.%s from public,anon,authenticated', fn);
  execute format('grant execute on function public.%s to service_role', fn);
 end loop;
end $$;
revoke execute on all functions in schema pms_private from public;
grant execute on function pms_private.can_access(uuid,text,uuid), pms_private.can_guest(uuid,uuid) to authenticated;
