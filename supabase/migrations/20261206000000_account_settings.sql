-- "Mi cuenta": name, verified change of e-mail, password, and deletion of the
-- account with its data. Everything here is called by the server only (service
-- role), after it checked who is asking and their password.

-- ---------------------------------------------------------------------------
-- 1. Deleting a person must never be blocked by what they authored: the record
--    keeps the author's id, as 20261121000000_member_account_deletion decided.

do $$
declare con record;
begin
 for con in
  select c.conrelid::regclass::text tbl, c.conname from pg_constraint c
  where c.contype = 'f' and c.confrelid = 'auth.users'::regclass and c.confdeltype in ('a', 'r')
   and c.connamespace in ('public'::regnamespace, 'pms_private'::regnamespace)
 loop
  execute format('alter table %s drop constraint %I', con.tbl, con.conname);
 end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Change of e-mail: a code sent to the NEW address. Only its HMAC is kept,
--    and attempts are counted under a row lock (no guessing in parallel).

create table pms_private.email_changes(
 user_id uuid primary key references auth.users(id) on delete cascade,
 email text not null check (length(email) between 3 and 255),
 code_hash text,                 -- null = nothing pending
 expires_at timestamptz not null,
 attempts integer not null default 0,
 sent_at timestamptz not null default now(),
 sends integer not null default 1,
 window_start timestamptz not null default now()
);
alter table pms_private.email_changes enable row level security;
revoke all on pms_private.email_changes from public, anon, authenticated;

/** 'ok' stores the code; 'cooldown' (1 minute) and 'limit' (8 a day) refuse it. */
create function public.pms_service_email_change_start(person uuid, address text, hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare c pms_private.email_changes;
begin
 perform pg_advisory_xact_lock(hashtextextended('cala-email-change:' || person::text, 0));
 select * into c from pms_private.email_changes where user_id = person for update;
 if c.user_id is not null then
  if c.sent_at > now() - interval '1 minute' then return 'cooldown'; end if;
  if c.window_start < now() - interval '1 day' then c.window_start := now(); c.sends := 0; end if;
  if c.sends >= 8 then return 'limit'; end if;
 end if;
 insert into pms_private.email_changes(user_id, email, code_hash, expires_at)
  values (person, lower(trim(address)), hash, now() + interval '10 minutes')
 on conflict (user_id) do update set email = excluded.email, code_hash = excluded.code_hash,
  expires_at = excluded.expires_at, attempts = 0, sent_at = now(), sends = c.sends + 1, window_start = c.window_start;
 return 'ok';
end $$;

/** One use: a right code is burnt. Five wrong ones lock it. */
create function public.pms_service_email_change_check(person uuid, hash text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c pms_private.email_changes;
begin
 select * into c from pms_private.email_changes where user_id = person for update;
 if c.code_hash is null then return '{"status":"missing"}'; end if;
 if c.attempts >= 5 then return '{"status":"locked"}'; end if;
 if c.expires_at < now() then return '{"status":"expired"}'; end if;
 if c.code_hash <> hash then
  update pms_private.email_changes set attempts = attempts + 1 where user_id = person;
  return '{"status":"invalid"}';
 end if;
 update pms_private.email_changes set code_hash = null where user_id = person;
 return jsonb_build_object('status', 'ok', 'email', c.email);
end $$;

create function public.pms_service_email_change_cancel(person uuid) returns void
language sql security definer set search_path = '' as $$
 update pms_private.email_changes set code_hash = null where user_id = person;
$$;

/**
 * Name or e-mail changed: the team sees it on its next sync. With a new e-mail,
 * the workspaces they own that billed the old one now bill the new one; returns
 * the Stripe customers to update.
 */
create function public.pms_service_account_changed(person uuid, old_email text default null, new_email text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare customers jsonb := '[]';
begin
 perform pms_private.log_rows(m.organization_id, 'organization_members', null)
  from public.organization_members m where m.user_id = person;
 if new_email is not null then
  with moved as (
   update public.organization_subscriptions s set billing_email = lower(new_email)
   where lower(s.billing_email) = lower(old_email) and exists(
    select 1 from public.organization_members m join public.roles r on r.id = m.role_id
    where m.organization_id = s.organization_id and m.user_id = person and r.key = 'owner')
   returning s.stripe_customer_id)
  select coalesce(jsonb_agg(stripe_customer_id) filter (where stripe_customer_id is not null), '[]') into customers from moved;
 end if;
 return customers;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Why people leave, and who looks after it

/** CALA's own team (not a customer's). 20261207000000_platform_admin gives it a panel. */
create table pms_private.platform_staff(
 user_id uuid primary key references auth.users(id) on delete cascade,
 role text not null check (role in ('owner', 'support', 'maintenance')),
 added_by uuid,
 created_at timestamptz not null default now()
);
alter table pms_private.platform_staff enable row level security;
revoke all on pms_private.platform_staff from public, anon, authenticated;

/**
 * One row per cancellation. `workspace_id`, the name and the e-mail are erased
 * when the workspace is deleted; an account deletion never has them. The column
 * is not called organization_id on purpose: the answer outlives the workspace.
 */
create table pms_private.cancellations(
 id uuid primary key default gen_random_uuid(),
 kind text not null check (kind in ('subscription', 'trial', 'account')),
 source text not null check (source in ('panel', 'stripe')),
 workspace_id uuid, workspace_name text, email text,
 plan_key text, status text,
 properties integer not null default 0, units integer not null default 0, members integer not null default 0,
 days integer not null default 0,
 reason text check (reason in ('price','missing_feature','hard_to_use','bugs','support','switched','closed_business','not_needed','other','undisclosed')),
 comment text check (length(comment) <= 1000),
 effective_at timestamptz,
 reverted_at timestamptz,
 state text not null default 'new' check (state in ('new', 'contacted', 'closed')),
 note text check (length(note) <= 2000),
 handled_by uuid, handled_at timestamptz,
 created_at timestamptz not null default now()
);
create index cancellations_created on pms_private.cancellations(created_at desc);
create index cancellations_workspace on pms_private.cancellations(workspace_id);
alter table pms_private.cancellations enable row level security;
revoke all on pms_private.cancellations from public, anon, authenticated;

/** The cancellation in course of a workspace, if any. */
create function pms_private.open_cancellation(org uuid) returns uuid
language sql stable security definer set search_path = '' as $$
 select c.id from pms_private.cancellations c
 where c.workspace_id = org and c.reverted_at is null and c.kind in ('subscription', 'trial')
  and (c.kind = 'trial' or c.effective_at is null or c.effective_at > now() - interval '1 day')
 order by c.created_at desc limit 1;
$$;

create function pms_private.new_cancellation(org uuid, what text, origin text, why text, detail text, effective timestamptz, anonymous boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare made uuid;
begin
 insert into pms_private.cancellations(kind, source, workspace_id, workspace_name, email, plan_key, status, properties, units, members, days, reason, comment, effective_at)
 select what, origin, case when not anonymous then o.id end, case when not anonymous then o.name end,
  case when not anonymous then s.billing_email end, s.plan_key, s.status,
  (select count(*) from public.properties p where p.organization_id = o.id),
  (select count(*) from public.units u where u.organization_id = o.id),
  (select count(*) from public.organization_members m where m.organization_id = o.id),
  greatest(0, extract(day from now() - o.created_at))::integer,
  why, nullif(left(trim(coalesce(detail, '')), 1000), ''), effective
 from public.organizations o left join public.organization_subscriptions s on s.organization_id = o.id
 where o.id = org returning id into made;
 return made;
end $$;

/**
 * Written from the panel (with the reason) and from Stripe's webhook (when it was
 * cancelled in Stripe's portal); whichever arrives first, there is one row.
 */
create function public.pms_service_cancellation_record(org uuid, what text, origin text, why text default null, detail text default null, effective timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare found_id uuid; made boolean := false;
begin
 perform pg_advisory_xact_lock(hashtextextended('cala-cancellation:' || org::text, 0));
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

/** They changed their mind before it ended. */
create function public.pms_service_cancellation_revert(org uuid) returns void
language sql security definer set search_path = '' as $$
 update pms_private.cancellations set reverted_at = now() where id = pms_private.open_cancellation(org);
$$;

/** Whether the cancellation in course already has a reason. */
create function public.pms_service_cancellation_explained(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from pms_private.cancellations where id = pms_private.open_cancellation(org) and reason is not null);
$$;

-- ---------------------------------------------------------------------------
-- 4. Deletion

/**
 * What remains to be done outside the database (accounts in Auth, files in
 * Cloudinary). Written in the same transaction as the deletion and retried by
 * the cron until done. Only ids: no personal data. A finished 'files' row stays
 * as the mark of a deleted workspace (late Stripe events look it up).
 */
create table pms_private.account_purges(
 kind text not null check (kind in ('user', 'files')),
 ref uuid not null,
 created_at timestamptz not null default now(),
 attempts integer not null default 0,
 next_at timestamptz not null default now(),
 done_at timestamptz,
 primary key(kind, ref)
);
alter table pms_private.account_purges enable row level security;
revoke all on pms_private.account_purges from public, anon, authenticated;

/** Workspaces that close with this person: they own them and nobody else does. */
create function pms_private.closing_workspaces(person uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
 select m.organization_id from public.organization_members m join public.roles r on r.id = m.role_id and r.key = 'owner'
 where m.user_id = person and not exists(
  select 1 from public.organization_members o join public.roles q on q.id = o.role_id and q.key = 'owner'
  where o.organization_id = m.organization_id and o.user_id <> person and o.status = 'active');
$$;

/** Shown before deleting, and what the server acts on. */
create function public.pms_service_account_overview(person uuid) returns jsonb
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
   from public.organization_members m join public.organizations o on o.id = m.organization_id
   join public.roles r on r.id = m.role_id
   left join public.organization_subscriptions s on s.organization_id = o.id
   where m.user_id = person), '[]'::jsonb));
$$;

/**
 * Deletes every row of one workspace. Tables are found in the catalogue, so one
 * added later is covered too; the order comes from the foreign keys (a table
 * still referenced is left for the next round).
 */
create function pms_private.delete_workspace(org uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare pending text[]; blocked text[]; tab text; prior text := current_setting('cala.bridge_origin', true);
begin
 -- Nobody can add rows to it meanwhile.
 perform 1 from public.organizations where id = org for update;
 if not found then return; end if;
 -- Rows being deleted are not changes to copy to the legacy website.
 perform set_config('cala.bridge_origin', 'pms', true);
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
 perform set_config('cala.bridge_origin', coalesce(prior, ''), true);
end $$;

/**
 * All or nothing: closes the workspaces only this person owns (the caller says
 * which ones it showed; any other set is refused), leaves the rest, and queues
 * the accounts and files to remove. The person's account can open nothing from
 * this moment.
 */
create function public.pms_service_account_delete(person uuid, closing uuid[], why text default null, detail text default null) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '50s' as $$
declare org uuid; actual uuid[]; teammates uuid[];
begin
 perform pg_advisory_xact_lock(hashtextextended('cala-account-delete:' || person::text, 0));
 -- CALA's team first leaves the team (its panel could be left without an owner).
 if exists(select 1 from pms_private.platform_staff where user_id = person) then raise exception 'STAFF_ACCOUNT'; end if;
 select coalesce(array_agg(o order by o), '{}') into actual from pms_private.closing_workspaces(person) o;
 if actual is distinct from (select coalesce(array_agg(c order by c), '{}') from (select distinct unnest(closing) c) q) then
  raise exception 'ACCOUNT_CHANGED';
 end if;
 select coalesce(array_agg(distinct m.user_id), '{}') into teammates
  from public.organization_members m where m.organization_id = any(actual) and m.user_id <> person;
 foreach org in array actual loop
  perform pms_private.new_cancellation(org, 'account', 'panel', why, detail, now(), true);
  perform pms_private.delete_workspace(org);
  insert into pms_private.account_purges(kind, ref) values ('files', org) on conflict do nothing;
 end loop;
 delete from public.member_property_scopes where user_id = person;
 delete from public.organization_members where user_id = person;
 -- Teammates without any other workspace: the same rule as removing them in Equipo.
 insert into pms_private.account_purges(kind, ref)
  select 'user', u from unnest(teammates || person) u
  where not exists(select 1 from public.organization_members m where m.user_id = u)
   and not exists(select 1 from pms_private.platform_staff s where s.user_id = u)
 on conflict (kind, ref) do update set done_at = null, attempts = 0, next_at = now();
 return jsonb_build_object('closed', cardinality(actual));
end $$;

/** Takes what is due. Someone who joined a workspace meanwhile is kept. */
create function public.pms_service_account_purges(max_items integer default 10) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare taken jsonb;
begin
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

create function public.pms_service_account_purged(item_kind text, item_ref uuid) returns void
language sql security definer set search_path = '' as $$
 update pms_private.account_purges set done_at = now() where kind = item_kind and ref = item_ref;
$$;

/** A Stripe event about a workspace its owner deleted. */
create function public.pms_service_workspace_deleted(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select exists(select 1 from pms_private.account_purges where kind = 'files' and ref = org);
$$;

do $$
declare fn text;
begin
 for fn in select unnest(array[
  'pms_service_email_change_start(uuid,text,text)','pms_service_email_change_check(uuid,text)','pms_service_email_change_cancel(uuid)',
  'pms_service_account_changed(uuid,text,text)','pms_service_account_overview(uuid)','pms_service_account_delete(uuid,uuid[],text,text)',
  'pms_service_account_purges(integer)','pms_service_account_purged(text,uuid)','pms_service_workspace_deleted(uuid)',
  'pms_service_cancellation_record(uuid,text,text,text,text,timestamptz)','pms_service_cancellation_revert(uuid)','pms_service_cancellation_explained(uuid)']) loop
  execute format('revoke all on function public.%s from public, anon, authenticated', fn);
  execute format('grant execute on function public.%s to service_role', fn);
 end loop;
end $$;
revoke all on function pms_private.closing_workspaces(uuid), pms_private.delete_workspace(uuid),
 pms_private.open_cancellation(uuid), pms_private.new_cancellation(uuid,text,text,text,text,timestamptz,boolean) from public, anon, authenticated;
