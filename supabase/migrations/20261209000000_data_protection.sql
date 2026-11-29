-- Nobody deletes a customer's data by mistake, with a stolen key or with someone
-- else's session, without it being refused or undone:
--
--  1. The server's key can no longer write tables: only call its functions.
--  2. What is deleted leaves a copy for 30 days (pms_private.deleted_rows).
--  3. Deleting or changing rows of several customers at once, emptying or
--     dropping tables, and deleting the account of someone who has a workspace
--     are refused. Not even the SQL editor does it by accident.
--  4. "Eliminar mi cuenta" closes the workspace at once and erases it 7 days
--     later; until then its owner can take it back.
--
-- On purpose (a migration that really must):   set local cala.allow = 'bulk';
-- 'erase' is what the deletion of an account uses: it leaves no copy.

-- ---------------------------------------------------------------------------
-- 1. The service key

revoke all on all tables in schema public from service_role;
grant select on public.organization_members, public.roles, public.role_permissions, public.organization_subscriptions, public.billing_events to service_role;
grant insert, update on public.organization_subscriptions to service_role;
grant insert on public.billing_events to service_role;
alter default privileges in schema public revoke all on tables from service_role;
alter default privileges in schema public revoke all on sequences from service_role;

create function pms_private.allows(variadic kinds text[]) returns boolean
language sql stable set search_path = '' as $$ select coalesce(current_setting('cala.allow', true), '') = any(kinds) $$;

-- ---------------------------------------------------------------------------
-- 2. A copy of what is deleted

create table pms_private.deleted_rows(
 id bigint generated always as identity primary key,
 at timestamptz not null default now(),
 tx bigint not null default txid_current(),
 tbl text not null,
 organization_id uuid,
 actor uuid,
 via text not null,
 data jsonb not null,
 restored_at timestamptz
);
create index deleted_rows_org on pms_private.deleted_rows(organization_id, at);
create index deleted_rows_at on pms_private.deleted_rows(at);
alter table pms_private.deleted_rows enable row level security;
revoke all on pms_private.deleted_rows from public, anon, authenticated, service_role;

/** The copy itself cannot be touched before its 30 days. */
create function pms_private.protect_copies() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if pms_private.allows('erase') or (tg_op = 'UPDATE' and pms_private.allows('bulk')) then return coalesce(new, old); end if;
 if tg_op = 'DELETE' and old.at < now() - interval '30 days' then return old; end if;
 raise exception 'PROTECTED_COPY';
end $$;
create trigger protect_copies before update or delete on pms_private.deleted_rows
 for each row execute function pms_private.protect_copies();

/**
 * After a delete. The argument is how many rows one statement may take: 0 for
 * what only goes with the whole account, 1 for what people delete one by one.
 */
create function pms_private.keep_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n bigint; orgs bigint;
begin
 if pms_private.allows('erase') then return null; end if;
 select count(*), count(distinct to_jsonb(g)->>'organization_id') into n, orgs from gone g;
 if n = 0 then return null; end if;
 if not pms_private.allows('bulk') and (n > tg_argv[0]::bigint or (orgs > 1 and tg_table_name <> 'reservation_trash')) then
  raise exception 'MASS_DELETE_BLOCKED: % (%)', tg_table_name, n
   using hint = 'Protegido para no perder datos de clientes. Ver docs/SEGURIDAD.md.';
 end if;
 insert into pms_private.deleted_rows(tbl, organization_id, actor, via, data)
 select tg_table_schema || '.' || tg_table_name,
  coalesce(d->>'organization_id', case tg_table_name when 'organizations' then d->>'id'
   when 'unit_attributes' then (select u.organization_id::text from public.units u where u.id = (d->>'unit_id')::uuid) end)::uuid, auth.uid(), session_user || ':' || coalesce(auth.uid()::text, '-'), d
 from (select to_jsonb(g) d from gone g) x;
 return null;
end $$;

/** A statement that changes rows of several customers is a mistake or an attack. */
create function pms_private.one_workspace() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if pms_private.allows('bulk', 'erase') then return null; end if;
 if (select count(*) from (select distinct c.organization_id from changed c limit 2) q) > 1 then
  raise exception 'MASS_UPDATE_BLOCKED: %', tg_table_name
   using hint = 'Protegido para no perder datos de clientes. Ver docs/SEGURIDAD.md.';
 end if;
 return null;
end $$;

create function pms_private.refuse_truncate() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if pms_private.allows('bulk', 'erase') then return null; end if;
 raise exception 'TRUNCATE_BLOCKED: %', tg_table_name using hint = 'Protegido para no perder datos de clientes. Ver docs/SEGURIDAD.md.';
end $$;

do $$ declare t record; begin
 for t in select n.nspname s, c.relname r,
   case when c.relname in ('organizations','properties','property_settings','guests','audit_logs','plans','permissions','roles','role_permissions','amenities','organization_subscriptions','cancellations') then '0'
    when c.relname in ('reservations','units','inventory_types','organization_members','platform_staff') then '1'
    when c.relname = 'rate_day' then '20000' else '500' end most
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and (n.nspname = 'public' and c.relname not in (
    -- Copies of something else, or of no use once gone.
    'idempotency_keys','billing_events','notifications','push_subscriptions','inventory_day','ical_events','outbox_events','automation_runs',
    'webhook_receipts','raw_provider_events','onboarding_drafts','workspace_preferences','jobs')
   or n.nspname = 'pms_private' and c.relname in ('support_tickets','support_messages','platform_notes','platform_staff','cancellations'))
 loop
  execute format('create trigger keep_deleted after delete on %I.%I referencing old table as gone for each statement execute function pms_private.keep_deleted(%L)', t.s, t.r, t.most);
 end loop;
 for t in select unnest(array['reservations','reservation_units','reservation_notes','guests','payments','folios','folio_items','units','inventory_types','inventory_blocks',
   'rate_plans','rate_day','properties','property_settings','tasks','message_templates','message_entries','conversations']) r loop
  execute format('create trigger one_workspace after update on public.%I referencing new table as changed for each statement execute function pms_private.one_workspace()', t.r);
 end loop;
 for t in select n.nspname s, c.relname r from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and n.nspname in ('public','pms_private','site') loop
  execute format('create trigger refuse_truncate before truncate on %I.%I for each statement execute function pms_private.refuse_truncate()', t.s, t.r);
 end loop;
end $$;

/** Dropping a table or a column takes the data with it. */
create function pms_private.refuse_drop() returns event_trigger
language plpgsql security definer set search_path = '' as $$
declare o record;
begin
 if pms_private.allows('bulk', 'erase') then return; end if;
 for o in select * from pg_event_trigger_dropped_objects() d where not d.is_temporary
  and (d.object_type in ('table', 'table column') and d.schema_name in ('public', 'pms_private', 'site')
   or d.object_type = 'schema' and d.object_name in ('public', 'pms_private', 'site')) loop
  raise exception 'DROP_BLOCKED: %', o.object_identity using hint = 'Protegido para no perder datos de clientes. Ver docs/SEGURIDAD.md.';
 end loop;
end $$;
do $$ begin
 execute 'create event trigger cala_refuse_drop on sql_drop execute function pms_private.refuse_drop()';
exception when insufficient_privilege or feature_not_supported then
 raise notice 'This server does not let the project create event triggers: dropping tables is not guarded.';
end $$;

/** Deleting a person in Auth would take their membership along. */
create function pms_private.keep_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if not pms_private.allows('erase') and (exists(select 1 from public.organization_members m where m.user_id = old.id)
   or exists(select 1 from pms_private.platform_staff s where s.user_id = old.id)) then
  raise exception 'ACCOUNT_IN_USE' using hint = 'Primero retira a esta persona de su espacio en CALA. Ver docs/SEGURIDAD.md.';
 end if;
 return old;
end $$;
create trigger cala_keep_account before delete on auth.users for each row execute function pms_private.keep_account();

/**
 * Puts back what a workspace deleted between two moments (most recent version
 * of each row). It never overwrites what exists. Only from the SQL editor.
 */
create function pms_private.recover_deleted(org uuid, since timestamptz, upto timestamptz default now(), only_tables text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare pending bigint[]; blocked bigint[]; k bigint; d pms_private.deleted_rows; done integer := 0; p record; n integer; why text;
begin
 perform set_config('cala.allow', 'bulk', true), set_config('cala.trash', 'on', true), set_config('cala.automation', 'on', true), set_config('cala.bridge_origin', 'pms', true);
 select array_agg(x.id order by x.id desc) into pending from pms_private.deleted_rows x
  where x.organization_id = org and x.at between since and upto and x.restored_at is null
   and (x.tbl = any(only_tables) or only_tables is null and x.tbl not in ('public.organization_members','public.member_property_scopes','public.channel_mappings','public.reservation_trash'))
   -- Rewritten every time a stay is saved: only of stays left without any.
   and (x.tbl <> 'public.reservation_units' or not exists(select 1 from public.reservation_units ru where ru.reservation_id = (x.data->>'reservation_id')::uuid)
    and x.tx = (select max(y.tx) from pms_private.deleted_rows y where y.tbl = x.tbl and y.data->>'reservation_id' = x.data->>'reservation_id' and y.at between since and upto));
 while cardinality(pending) > 0 loop
  blocked := '{}';
  foreach k in array pending loop
   select * into d from pms_private.deleted_rows where id = k;
   begin
    execute format('insert into %1$s select * from jsonb_populate_record(null::%1$s, $1) on conflict do nothing', d.tbl::regclass) using d.data;
    get diagnostics n = row_count;
    done := done + n;
    update pms_private.deleted_rows set restored_at = now() where id = k;
   exception when others then blocked := blocked || k; why := sqlerrm;
   end;
  end loop;
  exit when cardinality(blocked) = cardinality(pending);
  pending := blocked;
 end loop;
 for p in select r.property_id, min(r.arrival_date) a, max(r.departure_date) b from public.reservations r
  join pms_private.deleted_rows x on x.tbl = 'public.reservations' and x.data->>'id' = r.id::text and x.restored_at = now() group by 1 loop
  perform pms_private.recalculate(p.property_id, p.a, p.b + 1);
 end loop;
 perform set_config('cala.allow', '', true), set_config('cala.trash', '', true), set_config('cala.automation', '', true), set_config('cala.bridge_origin', '', true);
 return jsonb_build_object('restored', done, 'pending', coalesce(cardinality(blocked), 0), 'why', case when cardinality(blocked) > 0 then why end);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Seven days to take back a workspace

alter table public.organizations drop constraint organizations_status_check;
alter table public.organizations add constraint organizations_status_check check (status in ('active', 'suspended', 'closing'));

create table pms_private.workspace_closures(
 organization_id uuid primary key,
 closed_by uuid not null,
 prior_status text not null,
 /** The anonymous answer to "why are you leaving". */
 cancellation_id uuid,
 closed_at timestamptz not null default now(),
 erase_at timestamptz not null default now() + interval '7 days'
);
create index workspace_closures_due on pms_private.workspace_closures(erase_at);
alter table pms_private.workspace_closures enable row level security;
revoke all on pms_private.workspace_closures from public, anon, authenticated, service_role;
create trigger refuse_truncate before truncate on pms_private.workspace_closures for each statement execute function pms_private.refuse_truncate();

-- Closed (or suspended) workspaces do nothing by themselves: no guest e-mails,
-- no calendars, no incoming mail.
create or replace function pms_private.subscription_writable(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select coalesce((select o.status = 'active' from public.organizations o where o.id = org), true) and coalesce((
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
create or replace function public.pms_service_inbox_owner(local text) returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('organizationId',i.organization_id,'propertyId',i.property_id,'localPart',i.local_part,
  'reservations',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'code',r.confirmation_code,'source',r.source,'arrival',r.arrival_date,'departure',r.departure_date,'guest',trim(coalesce(g.first_name,'')||' '||coalesce(g.last_name,''))))
   from public.reservations r left join public.guests g on g.id=r.guest_id where r.property_id=i.property_id and r.status<>'draft' and r.departure_date>=current_date-60),'[]'::jsonb))
 from public.mail_inboxes i join public.organizations o on o.id=i.organization_id and o.status='active' where i.local_part=lower(local) $$;

create or replace function pms_private.closing_workspaces(person uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
 select m.organization_id from public.organization_members m join public.roles r on r.id = m.role_id and r.key = 'owner'
 join public.organizations w on w.id = m.organization_id and w.status <> 'closing'
 where m.user_id = person and not exists(
  select 1 from public.organization_members o join public.roles q on q.id = o.role_id and q.key = 'owner'
  where o.organization_id = m.organization_id and o.user_id <> person and o.status = 'active');
$$;
create or replace function public.pms_service_account_overview(person uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object(
  'pendingEmail', (select c.email from pms_private.email_changes c
    where c.user_id = person and c.code_hash is not null and c.expires_at > now()),
  'workspaces', coalesce((select jsonb_agg(jsonb_build_object(
    'id', o.id, 'name', o.name, 'role', r.key,
    'closes', o.id in (select pms_private.closing_workspaces(person)),
    'members', (select count(*) from public.organization_members x where x.organization_id = o.id and x.user_id <> person),
    'properties', (select count(*) from public.properties x where x.organization_id = o.id),
    'reservations', (select count(*) from public.reservations x where x.organization_id = o.id),
    'guests', (select count(*) from public.guests x where x.organization_id = o.id),
    'customer', s.stripe_customer_id, 'subscription', s.stripe_subscription_id
   ) order by m.joined_at, o.id)
   from public.organization_members m join public.organizations o on o.id = m.organization_id and o.status <> 'closing'
   join public.roles r on r.id = m.role_id
   left join public.organization_subscriptions s on s.organization_id = o.id
   where m.user_id = person), '[]'::jsonb));
$$;

/** Erases for good. Only for a workspace whose days are over. */
create or replace function pms_private.delete_workspace(org uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare pending text[]; blocked text[]; tab text; prior text := current_setting('cala.bridge_origin', true); allowed text := current_setting('cala.allow', true);
begin
 -- Nobody can add rows to it meanwhile.
 perform 1 from public.organizations where id = org for update;
 if not found then return; end if;
 -- Rows being deleted are not changes to copy to the legacy website, nor leave a copy.
 perform set_config('cala.bridge_origin', 'pms', true), set_config('cala.allow', 'erase', true);
 delete from public.unit_attributes a using public.units u where u.id = a.unit_id and u.organization_id = org;
 delete from public.role_permissions p using public.roles r where r.id = p.role_id and r.organization_id = org;
 select array_agg(format('%I.%I', n.nspname, c.relname)) into pending
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and n.nspname in ('public', 'pms_private')
   -- billing_events forgets the workspace by itself; the log goes at the end.
   and c.relname not in ('billing_events', 'workspace_log')
   and exists(select 1 from pg_catalog.pg_attribute a
    where a.attrelid = c.oid and a.attname = 'organization_id' and a.atttypid = 'uuid'::regtype and not a.attisdropped);
 loop
  blocked := '{}';
  foreach tab in array pending loop
   begin
    execute format('delete from %s where organization_id = $1', tab) using org;
   exception when foreign_key_violation then blocked := blocked || tab;
   end;
  end loop;
  exit when cardinality(blocked) = 0;
  if cardinality(blocked) = cardinality(pending) then raise exception 'WORKSPACE_DELETE_BLOCKED: %', blocked; end if;
  pending := blocked;
 end loop;
 -- What they said stays, without saying who.
 update pms_private.cancellations set workspace_id = null, workspace_name = null, email = null, note = null where workspace_id = org;
 delete from public.organizations where id = org;
 delete from pms_private.workspace_log where organization_id = org;
 perform set_config('cala.bridge_origin', coalesce(prior, ''), true), set_config('cala.allow', coalesce(allowed, ''), true);
end $$;

/**
 * All or nothing: closes the workspaces only this person owns (the caller says
 * which ones it showed; any other set is refused) and leaves the rest. Closed
 * means nobody enters from this moment; it is erased when its 7 days are over.
 */
create or replace function public.pms_service_account_delete(person uuid, closing uuid[], why text default null, detail text default null) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s' as $$
declare org uuid; actual uuid[]; said uuid; until timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended('cala-account-delete:' || person::text, 0));
 -- CALA's team first leaves the team (its panel could be left without an owner).
 if exists(select 1 from pms_private.platform_staff where user_id = person) then raise exception 'STAFF_ACCOUNT'; end if;
 select coalesce(array_agg(o order by o), '{}') into actual from pms_private.closing_workspaces(person) o;
 if actual is distinct from (select coalesce(array_agg(c order by c), '{}') from (select distinct unnest(closing) c) q) then
  raise exception 'ACCOUNT_CHANGED';
 end if;
 foreach org in array actual loop
  said := pms_private.new_cancellation(org, 'account', 'panel', why, detail, now() + interval '7 days', true);
  -- Stripe may have told its side first: there is one answer, without name.
  perform set_config('cala.allow', 'erase', true);
  delete from pms_private.cancellations c where c.workspace_id = org and c.source = 'stripe' and c.reverted_at is null
   and coalesce(c.reason, 'undisclosed') = 'undisclosed' and c.created_at > now() - interval '5 minutes';
  perform set_config('cala.allow', '', true);
  insert into pms_private.workspace_closures(organization_id, closed_by, prior_status, cancellation_id)
   select o.id, person, o.status, said from public.organizations o where o.id = org returning erase_at into until;
  update public.organizations set status = 'closing', updated_at = now() where id = org;
 end loop;
 -- A person's own places in several workspaces, in one go.
 perform set_config('cala.allow', 'bulk', true);
 delete from public.member_property_scopes s where s.user_id = person and not exists(select 1 from pms_private.workspace_closures c where c.organization_id = s.organization_id);
 delete from public.organization_members m where m.user_id = person and not exists(select 1 from pms_private.workspace_closures c where c.organization_id = m.organization_id);
 perform set_config('cala.allow', '', true);
 insert into pms_private.account_purges(kind, ref) select 'user', person
  where not exists(select 1 from public.organization_members m where m.user_id = person)
 on conflict (kind, ref) do update set done_at = null, attempts = 0, next_at = now();
 return jsonb_build_object('closed', cardinality(actual), 'eraseAt', until);
end $$;

create function pms_private.restore_workspace(org uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare c pms_private.workspace_closures;
begin
 delete from pms_private.workspace_closures where organization_id = org returning * into c;
 if c.organization_id is null then return false; end if;
 update public.organizations set status = c.prior_status, updated_at = now() where id = org;
 update pms_private.cancellations set reverted_at = now() where id = c.cancellation_id;
 return true;
end $$;

/** What this person closed and can still take back. */
create function public.pms_service_workspace_closure(person uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_agg(jsonb_build_object('name', o.name, 'eraseAt', c.erase_at) order by c.erase_at), '[]')
 from pms_private.workspace_closures c join public.organizations o on o.id = c.organization_id
 join public.organization_members m on m.organization_id = o.id and m.user_id = person and m.status = 'active'
 where c.closed_by = person;
$$;
/** They signed in again and asked for it. */
create function public.pms_service_workspace_restore(person uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare org uuid; n integer := 0;
begin
 for org in select c.organization_id from pms_private.workspace_closures c
  join public.organization_members m on m.organization_id = c.organization_id and m.user_id = person and m.status = 'active'
  where c.closed_by = person for update of c loop
  if pms_private.restore_workspace(org) then n := n + 1; end if;
 end loop;
 return n;
end $$;

/** One whose days are over. A failure waits an hour and never stops the rest. */
create function pms_private.erase_due_workspace() returns void
language plpgsql security definer set search_path = '' as $$
declare c pms_private.workspace_closures; people uuid[];
begin
 select * into c from pms_private.workspace_closures where erase_at <= now() order by erase_at limit 1 for update skip locked;
 if c.organization_id is null then return; end if;
 begin
  select coalesce(array_agg(m.user_id), '{}') into people from public.organization_members m where m.organization_id = c.organization_id;
  perform pms_private.delete_workspace(c.organization_id);
  insert into pms_private.account_purges(kind, ref) values ('files', c.organization_id) on conflict do nothing;
  -- Whoever has no other workspace: the same rule as removing them in Equipo.
  insert into pms_private.account_purges(kind, ref)
   select 'user', u from unnest(people) u
   where not exists(select 1 from public.organization_members m where m.user_id = u)
    and not exists(select 1 from pms_private.platform_staff s where s.user_id = u)
  on conflict (kind, ref) do update set done_at = null, attempts = 0, next_at = now();
 exception when others then
  raise warning 'CALA: workspace % could not be erased: %', c.organization_id, sqlerrm;
  update pms_private.workspace_closures set erase_at = now() + interval '1 hour' where organization_id = c.organization_id;
 end;
end $$;

create or replace function public.pms_service_account_purges(max_items integer default 10) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare taken jsonb;
begin
 perform pms_private.erase_due_workspace();
 delete from pms_private.account_purges p where p.kind = 'user'
  and (p.done_at is not null or exists(select 1 from public.organization_members m where m.user_id = p.ref)
   or exists(select 1 from pms_private.platform_staff s where s.user_id = p.ref));
 with due as (
  select p.kind, p.ref from pms_private.account_purges p where p.done_at is null and p.next_at <= now()
  order by p.next_at limit greatest(1, least(max_items, 50)) for update skip locked),
 claimed as (
  update pms_private.account_purges p set attempts = p.attempts + 1,
   next_at = now() + least(p.attempts + 1, 72) * interval '10 minutes'
  from due where p.kind = due.kind and p.ref = due.ref returning p.kind, p.ref)
 select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'ref', ref)), '[]') into taken from claimed;
 return taken;
end $$;

/** A Stripe event about a workspace its owner deleted (or is about to lose). */
create or replace function public.pms_service_workspace_deleted(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from pms_private.account_purges where kind = 'files' and ref = org)
  or exists(select 1 from pms_private.workspace_closures where organization_id = org);
$$;

create or replace function public.pms_service_cancellation_record(org uuid, what text, origin text, why text default null, detail text default null, effective timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare found_id uuid; made boolean := false;
begin
 perform pg_advisory_xact_lock(hashtextextended('cala-cancellation:' || org::text, 0));
 -- Whoever closed their account already answered, without their name.
 if exists(select 1 from pms_private.workspace_closures where organization_id = org) then return jsonb_build_object('id', null, 'created', false); end if;
 found_id := pms_private.open_cancellation(org);
 if found_id is null then
  found_id := pms_private.new_cancellation(org, what, origin, why, detail, effective, false);
  made := true;
 else
  update pms_private.cancellations c set
   reason = case when origin = 'panel' then coalesce(why, c.reason) else coalesce(c.reason, why) end,
   comment = case when origin = 'panel' then coalesce(nullif(left(trim(coalesce(detail, '')), 1000), ''), c.comment) else coalesce(c.comment, nullif(left(trim(coalesce(detail, '')), 1000), '')) end,
   effective_at = coalesce(effective, c.effective_at)
  where c.id = found_id;
 end if;
 return jsonb_build_object('id', found_id, 'created', made);
end $$;

-- ---------------------------------------------------------------------------
-- 4. CALA's team sees it and can give it back

create or replace function pms_private.customer_state(org_status text, s public.organization_subscriptions) returns text
language sql stable security definer set search_path = '' as $$
 select case
  when org_status in ('suspended', 'closing') then org_status
  when s.organization_id is null then 'internal'
  when s.status = 'trialing' and not pms_private.subscription_writable(s.organization_id) then 'trial_over'
  when s.status in ('active', 'trialing', 'past_due') and s.cancel_at_period_end then 'canceling'
  when s.status = 'trialing' then 'trial'
  when s.status = 'active' then 'active'
  when s.status in ('past_due', 'unpaid') then 'past_due'
  when s.status in ('canceled', 'incomplete_expired') then 'canceled'
  else 'inactive' end;
$$;
create or replace function pms_private.customer_rows(only_one uuid default null) returns table(id uuid, name text, state text, info jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
 return query select o.id, o.name, pms_private.customer_state(o.status, s),
  jsonb_build_object('id', o.id, 'name', o.name, 'state', pms_private.customer_state(o.status, s), 'createdAt', o.created_at,
   'plan', s.plan_key, 'status', s.status, 'trialEndsAt', s.trial_ends_at, 'periodEnd', s.current_period_end,
   'cancelAtPeriodEnd', coalesce(s.cancel_at_period_end, false), 'billingEmail', s.billing_email,
   'paying', s.stripe_subscription_id is not null, 'writable', pms_private.subscription_writable(o.id),
   'eraseAt', (select c.erase_at from pms_private.workspace_closures c where c.organization_id = o.id),
   'owner', w.name, 'ownerEmail', w.email, 'lastSeen', w.seen,
   'members', (select count(*) from public.organization_members m where m.organization_id = o.id),
   'properties', (select count(*) from public.properties p where p.organization_id = o.id),
   'units', (select count(*) from public.units u where u.organization_id = o.id))
 from public.organizations o
 left join public.organization_subscriptions s on s.organization_id = o.id
 left join lateral (
  select pms_private.account_name(m.user_id) name, pms_private.account_email(m.user_id) email,
   (select max(u.last_sign_in_at) from public.organization_members mm join auth.users u on u.id = mm.user_id where mm.organization_id = o.id) seen
  from public.organization_members m join public.roles r on r.id = m.role_id
  where m.organization_id = o.id and r.key = 'owner' order by m.joined_at limit 1) w on true
 where only_one is null or o.id = only_one;
end $$;

alter function public.platform_write(jsonb) rename to platform_write_base;
revoke all on function public.platform_write_base(jsonb) from public, anon, authenticated, service_role;
create function public.platform_write(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare act text := coalesce(command->>'type', ''); target uuid := case when command->>'id' ~ '^[0-9a-f-]{36}$' then (command->>'id')::uuid end;
begin
 if act = 'customer.restore' then
  perform pms_private.require_staff('support');
  if target is null or not pms_private.restore_workspace(target) then raise exception 'NOT_FOUND'; end if;
  perform pms_private.platform_log(act, target::text);
  return jsonb_build_object('ok', true);
 end if;
 if act in ('customer.status', 'customer.trial') and exists(select 1 from pms_private.workspace_closures c where c.organization_id = target) then
  perform pms_private.require_staff('support');
  raise exception 'CLOSING';
 end if;
 return public.platform_write_base(command);
end $$;

create or replace function public.pms_service_housekeeping() returns void
language plpgsql security definer set search_path = '' as $$
begin
 delete from pms_private.workspace_log where at < now() - interval '26 hours';
 delete from public.idempotency_keys where created_at < now() - interval '30 days';
 delete from public.billing_events where received_at < now() - interval '90 days';
 delete from pms_private.platform_audit where created_at < now() - interval '2 years';
 delete from pms_private.throttle where until < now() - interval '1 hour';
 delete from pms_private.deleted_rows where at < now() - interval '30 days';
 -- Saving a stay rewrites its unit: those are not losses.
 perform set_config('cala.allow', 'erase', true);
 delete from pms_private.deleted_rows d where d.tbl = 'public.reservation_units' and d.at < now() - interval '1 hour'
  and exists(select 1 from public.reservation_units ru where ru.reservation_id = (d.data->>'reservation_id')::uuid);
 perform set_config('cala.allow', '', true);
 insert into pms_private.platform_state(key, at) values ('housekeeping', now()) on conflict (key) do update set at = now();
end $$;

-- ---------------------------------------------------------------------------
-- 5. Grants
revoke all on function public.pms_service_workspace_closure(uuid), public.pms_service_workspace_restore(uuid), public.platform_write(jsonb) from public, anon, authenticated;
grant execute on function public.pms_service_workspace_closure(uuid), public.pms_service_workspace_restore(uuid) to service_role;
grant execute on function public.platform_write(jsonb) to authenticated;
revoke all on function pms_private.allows(text[]), pms_private.protect_copies(), pms_private.keep_deleted(), pms_private.one_workspace(), pms_private.refuse_truncate(),
 pms_private.refuse_drop(), pms_private.keep_account(), pms_private.recover_deleted(uuid, timestamptz, timestamptz, text[]), pms_private.restore_workspace(uuid),
 pms_private.erase_due_workspace() from public, anon, authenticated, service_role;
