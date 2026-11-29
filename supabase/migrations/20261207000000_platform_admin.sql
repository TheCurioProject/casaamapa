-- The CALA team's own panel (/cala/equipo/): customers, cancellations, support,
-- notices and the health of the system. It is a separate door: staff see accounts
-- and figures, never a customer's reservations, guests or messages.
--
-- * pms_private.platform_staff (previous migration) says who is staff. Nobody can
--   add themselves: rows are written by another owner or from the SQL editor.
-- * platform_me / platform_read / platform_write run as the signed-in person and
--   check the team here, in the database, on every call. Writes leave a trace in
--   platform_audit.
-- * pms_support is the customer's side of support (their own conversations).

-- ---------------------------------------------------------------------------
-- 1. Tables. `workspace_id` (not organization_id): see cancellations.

create table pms_private.support_tickets(
 id uuid primary key default gen_random_uuid(),
 number bigint generated always as identity,
 workspace_id uuid not null,
 user_id uuid not null,
 category text not null check (category in ('question', 'problem', 'billing', 'idea')),
 subject text not null check (length(subject) between 1 and 140),
 status text not null default 'open' check (status in ('open', 'waiting', 'closed')),
 priority boolean not null default false,
 assignee_id uuid,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index support_tickets_status on pms_private.support_tickets(status, updated_at desc);
create index support_tickets_person on pms_private.support_tickets(user_id, updated_at desc);
create index support_tickets_workspace on pms_private.support_tickets(workspace_id);
create table pms_private.support_messages(
 id uuid primary key default gen_random_uuid(),
 ticket_id uuid not null references pms_private.support_tickets(id) on delete cascade,
 -- 'note' is only for the team.
 side text not null check (side in ('customer', 'staff', 'note')),
 author_id uuid,
 body text not null check (length(body) between 1 and 4000),
 created_at timestamptz not null default now()
);
create index support_messages_ticket on pms_private.support_messages(ticket_id, created_at);
create table pms_private.platform_notices(
 id uuid primary key default gen_random_uuid(),
 kind text not null check (kind in ('info', 'maintenance', 'warning')),
 es text not null check (length(es) between 1 and 300),
 en text not null default '' check (length(en) <= 300),
 starts_at timestamptz not null default now(),
 ends_at timestamptz,
 active boolean not null default true,
 created_by uuid,
 created_at timestamptz not null default now()
);
create table pms_private.platform_notes(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 author_id uuid,
 body text not null check (length(body) between 1 and 2000),
 created_at timestamptz not null default now()
);
create index platform_notes_workspace on pms_private.platform_notes(workspace_id, created_at desc);
create table pms_private.platform_audit(
 id bigint generated always as identity primary key,
 actor_id uuid,
 action text not null,
 target text,
 detail jsonb not null default '{}',
 created_at timestamptz not null default now()
);
create index platform_audit_created on pms_private.platform_audit(created_at desc);
/** Last time each scheduled task ran. */
create table pms_private.platform_state(
 key text primary key,
 at timestamptz not null default now()
);
do $$ declare t text; begin
 foreach t in array array['support_tickets','support_messages','platform_notices','platform_notes','platform_audit','platform_state'] loop
  execute format('alter table pms_private.%I enable row level security', t);
  execute format('revoke all on pms_private.%I from public, anon, authenticated', t);
 end loop;
end $$;

-- A deleted workspace takes its conversations and the team's notes with it.
create function pms_private.forget_workspace() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 delete from pms_private.support_tickets where workspace_id = old.id;
 delete from pms_private.platform_notes where workspace_id = old.id;
 update pms_private.platform_audit set target = null, detail = '{}' where target = old.id::text;
 return old;
end $$;
create trigger cala_forget_workspace after delete on public.organizations
 for each row execute function pms_private.forget_workspace();

-- ---------------------------------------------------------------------------
-- 2. Who is asking

create function pms_private.staff_role() returns text
language plpgsql stable security definer set search_path = '' as $$
begin
 if auth.uid() is null or not pms_private.session_alive() then return null; end if;
 return (select s.role from pms_private.platform_staff s where s.user_id = auth.uid());
end $$;
/** 'owner' may everything; the rest, what their work needs. */
create function pms_private.require_staff(variadic allowed text[]) returns text
language plpgsql stable security definer set search_path = '' as $$
declare r text := pms_private.staff_role();
begin
 if r is null or not (r = 'owner' or r = any(allowed)) then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
 return r;
end $$;
create function pms_private.account_name(person uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin
 return coalesce((select coalesce(nullif(trim(u.raw_user_meta_data->>'name'), ''), split_part(u.email, '@', 1)) from auth.users u where u.id = person), 'Cuenta eliminada');
end $$;
create function pms_private.account_email(person uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
begin return (select u.email from auth.users u where u.id = person); end $$;

/** null for everyone who is not staff: sign-in asks this to know where to go. */
create function public.platform_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r text := pms_private.staff_role();
begin
 if r is null then return null; end if;
 return jsonb_build_object('id', auth.uid(), 'role', r, 'name', pms_private.account_name(auth.uid()), 'email', pms_private.account_email(auth.uid()),
  'workspace', exists(select 1 from public.organization_members m where m.user_id = auth.uid() and m.status = 'active'),
  'tickets', (select count(*) from pms_private.support_tickets where status = 'open'),
  'cancellations', (select count(*) from pms_private.cancellations where state = 'new' and reverted_at is null));
end $$;

-- ---------------------------------------------------------------------------
-- 3. What staff read

/** One word for where a customer is. */
create function pms_private.customer_state(org_status text, s public.organization_subscriptions) returns text
language sql stable security definer set search_path = '' as $$
 select case
  when org_status = 'suspended' then 'suspended'
  when s.organization_id is null then 'internal'
  when s.status = 'trialing' and not pms_private.subscription_writable(s.organization_id) then 'trial_over'
  when s.status in ('active', 'trialing', 'past_due') and s.cancel_at_period_end then 'canceling'
  when s.status = 'trialing' then 'trial'
  when s.status = 'active' then 'active'
  when s.status in ('past_due', 'unpaid') then 'past_due'
  when s.status in ('canceled', 'incomplete_expired') then 'canceled'
  else 'inactive' end;
$$;

create function pms_private.customer_rows(only_one uuid default null) returns table(id uuid, name text, state text, info jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
 return query select o.id, o.name, pms_private.customer_state(o.status, s),
  jsonb_build_object('id', o.id, 'name', o.name, 'state', pms_private.customer_state(o.status, s), 'createdAt', o.created_at,
   'plan', s.plan_key, 'status', s.status, 'trialEndsAt', s.trial_ends_at, 'periodEnd', s.current_period_end,
   'cancelAtPeriodEnd', coalesce(s.cancel_at_period_end, false), 'billingEmail', s.billing_email,
   'paying', s.stripe_subscription_id is not null, 'writable', pms_private.subscription_writable(o.id),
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

create function pms_private.ticket_row(t pms_private.support_tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('id', t.id, 'number', t.number, 'workspaceId', t.workspace_id,
  'workspace', (select o.name from public.organizations o where o.id = t.workspace_id),
  'person', pms_private.account_name(t.user_id), 'email', pms_private.account_email(t.user_id),
  'category', t.category, 'subject', t.subject, 'status', t.status, 'priority', t.priority,
  'assignee', case when t.assignee_id is not null then pms_private.account_name(t.assignee_id) end,
  'createdAt', t.created_at, 'updatedAt', t.updated_at);
$$;

/** Technical state: counts, errors and sizes. No customer content. */
create function pms_private.platform_system() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
 return jsonb_build_object(
  'database', jsonb_build_object('bytes', pg_database_size(current_database()),
   'tables', (select coalesce(jsonb_agg(q), '[]') from (
     select c.relname as name, pg_total_relation_size(c.oid) as bytes, greatest(c.reltuples, 0)::bigint as rows
     from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where c.relkind = 'r' and n.nspname in ('public', 'pms_private') order by 2 desc limit 8) q)),
  'totals', jsonb_build_object('people', (select count(*) from auth.users), 'workspaces', (select count(*) from public.organizations),
   'properties', (select count(*) from public.properties), 'units', (select count(*) from public.units)),
  'calendars', jsonb_build_object('total', (select count(*) from public.calendar_links),
   'errors', (select count(*) from public.calendar_links where status = 'error'),
   'stale', (select count(*) from public.calendar_links l where coalesce(l.last_sync_at, l.created_at) < now() - interval '2 hours' and pms_private.subscription_writable(l.organization_id)),
   'lastSync', (select max(last_sync_at) from public.calendar_links),
   'list', (select coalesce(jsonb_agg(q), '[]') from (
     select o.name as workspace, l.provider, left(l.last_error, 200) as error, l.last_sync_at as at
     from public.calendar_links l join public.organizations o on o.id = l.organization_id
     where l.status = 'error' order by l.last_sync_at desc nulls last limit 12) q)),
  'guestMail', jsonb_build_object(
   'sent', (select count(*) from public.guest_mail_deliveries where status = 'sent' and created_at > now() - interval '24 hours'),
   'failed', (select count(*) from public.guest_mail_deliveries where status = 'failed' and created_at > now() - interval '7 days'),
   'stuck', (select count(*) from public.guest_mail_deliveries where status = 'sending' and created_at < now() - interval '30 minutes'),
   'list', (select coalesce(jsonb_agg(q), '[]') from (
     select o.name as workspace, left(d.failure, 200) as error, d.created_at as at
     from public.guest_mail_deliveries d join public.organizations o on o.id = d.organization_id
     where d.status = 'failed' and d.created_at > now() - interval '7 days' order by d.created_at desc limit 12) q)),
  'replies', jsonb_build_object(
   'queued', (select count(*) from public.ota_messages where status in ('queued', 'sending') and created_at < now() - interval '15 minutes'),
   'failed', (select count(*) from public.ota_messages where status = 'failed' and created_at > now() - interval '7 days')),
  'push', jsonb_build_object('waiting', (select count(*) from public.notifications n where n.pushed_at is null and n.created_at between now() - interval '1 day' and now() - interval '15 minutes'
    and exists(select 1 from public.push_subscriptions p where p.user_id = n.user_id))),
  'jobs', jsonb_build_object('failed', (select count(*) from public.jobs where status in ('failed', 'dead_letter') and created_at > now() - interval '7 days')),
  'purges', jsonb_build_object('pending', (select count(*) from pms_private.account_purges where done_at is null),
   'oldest', (select min(created_at) from pms_private.account_purges where done_at is null)),
  'billing', jsonb_build_object('lastEvent', (select max(received_at) from public.billing_events), 'week', (select count(*) from public.billing_events where received_at > now() - interval '7 days')),
  'cron', (select coalesce(jsonb_object_agg(key, at), '{}') from pms_private.platform_state));
end $$;

create function public.platform_read(view text, args jsonb default '{}') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare who text := pms_private.require_staff('support', 'maintenance'); target uuid; term text := lower(trim(coalesce(args->>'q', ''))); result jsonb;
begin
 target := case when args->>'id' ~ '^[0-9a-f-]{36}$' then (args->>'id')::uuid end;
 if view = 'summary' then
  with c as (select * from pms_private.customer_rows())
  select jsonb_build_object(
   'states', (select coalesce(jsonb_object_agg(state, n), '{}') from (select state, count(*) n from c group by state) q),
   'mrr', (select coalesce(sum(p.price_minor), 0) from public.organization_subscriptions s join public.plans p on p.key = s.plan_key
     where s.status in ('active', 'past_due') and s.stripe_subscription_id is not null),
   'signups', (select count(*) from c where (info->>'createdAt')::timestamptz > now() - interval '30 days'),
   'signupsBefore', (select count(*) from c where (info->>'createdAt')::timestamptz between now() - interval '60 days' and now() - interval '30 days'),
   'trials', (select coalesce(jsonb_agg(info order by info->>'trialEndsAt'), '[]') from c where state = 'trial' and (info->>'trialEndsAt')::timestamptz < now() + interval '7 days'),
   'recent', (select coalesce(jsonb_agg(info), '[]') from (select info from c order by info->>'createdAt' desc limit 6) q),
   'cancellations', (select count(*) from pms_private.cancellations where created_at > now() - interval '30 days' and reverted_at is null),
   'reasons', (select coalesce(jsonb_agg(q), '[]') from (select coalesce(reason, 'unanswered') as reason, count(*) as count from pms_private.cancellations
     where created_at > now() - interval '90 days' and reverted_at is null group by 1 order by 2 desc) q),
   'openTickets', (select count(*) from pms_private.support_tickets where status = 'open'),
   'newCancellations', (select count(*) from pms_private.cancellations where state = 'new' and reverted_at is null),
   'system', pms_private.platform_system()) into result;
 elsif view = 'customers' then
  select coalesce(jsonb_agg(info), '[]') into result from (
   select info from pms_private.customer_rows() c
   where (coalesce(args->>'state', '') = '' or c.state = args->>'state')
    and (term = '' or lower(c.name) like '%' || term || '%' or lower(coalesce(info->>'ownerEmail', '')) like '%' || term || '%' or lower(coalesce(info->>'owner', '')) like '%' || term || '%'
      or lower(coalesce(info->>'billingEmail', '')) like '%' || term || '%')
   order by info->>'createdAt' desc limit 200) q;
 elsif view = 'customer' then
  select c.info || jsonb_build_object(
   'team', (select coalesce(jsonb_agg(jsonb_build_object('id', m.user_id, 'name', pms_private.account_name(m.user_id), 'email', pms_private.account_email(m.user_id),
      'role', r.key, 'status', m.status,
      'lastSeen', (select u.last_sign_in_at from auth.users u where u.id = m.user_id),
      'activated', (select u.email_confirmed_at is not null from auth.users u where u.id = m.user_id)) order by pms_private.role_rank(r.key) desc, m.joined_at), '[]')
     from public.organization_members m join public.roles r on r.id = m.role_id where m.organization_id = target),
   'places', (select coalesce(jsonb_agg(jsonb_build_object('name', p.name, 'city', p.city, 'concept', p.concept,
      'units', (select count(*) from public.units u where u.property_id = p.id),
      'calendars', (select count(*) from public.calendar_links l where l.property_id = p.id),
      'calendarErrors', (select count(*) from public.calendar_links l where l.property_id = p.id and l.status = 'error')) order by p.created_at), '[]')
     from public.properties p where p.organization_id = target),
   'notes', (select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'author', pms_private.account_name(n.author_id), 'body', n.body, 'at', n.created_at) order by n.created_at desc), '[]')
     from pms_private.platform_notes n where n.workspace_id = target),
   'tickets', (select coalesce(jsonb_agg(pms_private.ticket_row(t) order by t.updated_at desc), '[]') from pms_private.support_tickets t where t.workspace_id = target),
   'cancellations', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') from pms_private.cancellations x where x.workspace_id = target))
  into result from pms_private.customer_rows(target) c where target is not null;
  if result is null then raise exception 'NOT_FOUND'; end if;
 elsif view = 'cancellations' then
  select coalesce(jsonb_agg(to_jsonb(x) || jsonb_build_object('handledBy', case when x.handled_by is not null then pms_private.account_name(x.handled_by) end) order by x.created_at desc), '[]') into result
  from (select * from pms_private.cancellations c
   where (coalesce(args->>'state', '') = '' or c.state = args->>'state')
    and (coalesce(args->>'reason', '') = '' or coalesce(c.reason, 'unanswered') = args->>'reason')
   order by c.created_at desc limit 500) x;
 elsif view = 'tickets' then
  select coalesce(jsonb_agg(info), '[]') into result from (
   select pms_private.ticket_row(t) || jsonb_build_object('last', (select jsonb_build_object('side', m.side, 'body', left(m.body, 140)) from pms_private.support_messages m
      where m.ticket_id = t.id and m.side <> 'note' order by m.created_at desc limit 1)) info
   from pms_private.support_tickets t where coalesce(args->>'status', '') = '' or t.status = args->>'status'
   order by (t.status = 'open') desc, t.priority desc, t.updated_at desc limit 200) q;
 elsif view = 'ticket' then
  select pms_private.ticket_row(t) || jsonb_build_object('messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'side', m.side,
     'author', pms_private.account_name(m.author_id), 'body', m.body, 'at', m.created_at) order by m.created_at), '[]') from pms_private.support_messages m where m.ticket_id = t.id))
  into result from pms_private.support_tickets t where t.id = target;
  if result is null then raise exception 'NOT_FOUND'; end if;
 elsif view = 'notices' then
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'es', n.es, 'en', n.en, 'startsAt', n.starts_at, 'endsAt', n.ends_at, 'active', n.active,
    'live', n.active and n.starts_at <= now() and (n.ends_at is null or n.ends_at > now()), 'author', pms_private.account_name(n.created_by)) order by n.created_at desc), '[]')
  into result from (select * from pms_private.platform_notices order by created_at desc limit 50) n;
 elsif view = 'system' then
  result := pms_private.platform_system();
 elsif view = 'staff' then
  perform pms_private.require_staff('owner');
  select coalesce(jsonb_agg(jsonb_build_object('id', s.user_id, 'role', s.role, 'name', pms_private.account_name(s.user_id), 'email', pms_private.account_email(s.user_id), 'since', s.created_at,
    'activated', (select u.email_confirmed_at is not null from auth.users u where u.id = s.user_id), 'lastSeen', (select u.last_sign_in_at from auth.users u where u.id = s.user_id)) order by s.created_at), '[]')
  into result from pms_private.platform_staff s;
 elsif view = 'audit' then
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'who', pms_private.account_name(a.actor_id), 'action', a.action, 'target', a.target, 'detail', a.detail, 'at', a.created_at) order by a.id desc), '[]')
  into result from (select * from pms_private.platform_audit order by id desc limit 200) a;
 else raise exception 'NOT_FOUND';
 end if;
 return result;
end $$;

-- ---------------------------------------------------------------------------
-- 4. What staff do

create function pms_private.platform_log(what text, subject text, extra jsonb default '{}') returns void
language sql security definer set search_path = '' as $$
 insert into pms_private.platform_audit(actor_id, action, target, detail) values (auth.uid(), what, subject, coalesce(extra, '{}'));
$$;

create function public.platform_write(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare act text := coalesce(command->>'type', ''); target uuid; t pms_private.support_tickets; s public.organization_subscriptions; person uuid; body text := trim(coalesce(command->>'body', '')); made uuid; next_end timestamptz;
begin
 perform pms_private.require_staff('support', 'maintenance');
 target := case when command->>'id' ~ '^[0-9a-f-]{36}$' then (command->>'id')::uuid end;

 if act = 'cancellation.update' then
  perform pms_private.require_staff('support');
  if coalesce(command->>'state', '') not in ('new', 'contacted', 'closed') then raise exception 'VALIDATION'; end if;
  update pms_private.cancellations set state = command->>'state', note = nullif(left(trim(coalesce(command->>'note', '')), 2000), ''), handled_by = auth.uid(), handled_at = now() where id = target;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform pms_private.platform_log(act, target::text, jsonb_build_object('state', command->>'state'));

 elsif act in ('ticket.reply', 'ticket.note') then
  if length(body) not between 1 and 4000 then raise exception 'VALIDATION'; end if;
  select * into t from pms_private.support_tickets where id = target for update;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  insert into pms_private.support_messages(ticket_id, side, author_id, body) values (t.id, case act when 'ticket.note' then 'note' else 'staff' end, auth.uid(), body);
  if act = 'ticket.reply' then
   update pms_private.support_tickets set status = 'waiting', updated_at = now(), assignee_id = coalesce(assignee_id, auth.uid()) where id = t.id;
   -- The customer's bell (and their phone, if it has notifications on).
   if exists(select 1 from public.organization_members m where m.organization_id = t.workspace_id and m.user_id = t.user_id and m.status = 'active') then
    insert into public.notifications(organization_id, user_id, kind, title, body, url, dedupe_key)
     values (t.workspace_id, t.user_id, 'support.reply', 'Soporte CALA te respondió', left(t.subject, 200), '/admin/soporte/', 'support:' || t.id || ':' || extract(epoch from clock_timestamp()));
   end if;
  end if;
  perform pms_private.platform_log(act, t.workspace_id::text, jsonb_build_object('ticket', t.number));
  return jsonb_build_object('ok', true, 'number', t.number, 'subject', t.subject, 'email', pms_private.account_email(t.user_id));

 elsif act = 'ticket.update' then
  if coalesce(command->>'status', '') not in ('open', 'waiting', 'closed') then raise exception 'VALIDATION'; end if;
  update pms_private.support_tickets set status = command->>'status', priority = coalesce((command->>'priority')::boolean, priority), updated_at = now() where id = target returning * into t;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  perform pms_private.platform_log(act, t.workspace_id::text, jsonb_build_object('ticket', t.number, 'status', t.status));

 elsif act = 'customer.note' then
  if length(body) not between 1 and 2000 or not exists(select 1 from public.organizations where id = target) then raise exception 'VALIDATION'; end if;
  insert into pms_private.platform_notes(workspace_id, author_id, body) values (target, auth.uid(), body);
  perform pms_private.platform_log(act, target::text);

 elsif act = 'customer.trial' then
  perform pms_private.require_staff('support');
  if coalesce((command->>'days')::integer, 0) not between 1 and 90 then raise exception 'VALIDATION'; end if;
  select * into s from public.organization_subscriptions where organization_id = target for update;
  if s.organization_id is null then raise exception 'NOT_FOUND'; end if;
  -- Stripe decides for whoever pays through it.
  if s.stripe_subscription_id is not null and s.status not in ('canceled', 'incomplete_expired') then raise exception 'PAYING_CUSTOMER'; end if;
  next_end := greatest(now(), case when s.status = 'trialing' then coalesce(s.trial_ends_at, now()) else now() end) + make_interval(days => (command->>'days')::integer);
  update public.organization_subscriptions set status = 'trialing', trial_ends_at = next_end, cancel_at_period_end = false, updated_at = now() where organization_id = target;
  update pms_private.cancellations set reverted_at = now() where id = pms_private.open_cancellation(target);
  perform pms_private.platform_log(act, target::text, jsonb_build_object('days', command->'days', 'until', next_end));

 elsif act = 'customer.status' then
  perform pms_private.require_staff('owner');
  if coalesce(command->>'status', '') not in ('active', 'suspended') then raise exception 'VALIDATION'; end if;
  update public.organizations set status = command->>'status', updated_at = now() where id = target;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform pms_private.platform_log(act, target::text, jsonb_build_object('status', command->>'status'));

 elsif act = 'customer.password_link' then
  -- Only checks and writes it down; the server sends the e-mail.
  perform pms_private.require_staff('support');
  person := (command->>'person')::uuid;
  if not exists(select 1 from public.organization_members where organization_id = target and user_id = person) then raise exception 'NOT_FOUND'; end if;
  perform pms_private.platform_log(act, target::text);
  return jsonb_build_object('ok', true, 'email', pms_private.account_email(person));

 elsif act = 'notice.save' then
  perform pms_private.require_staff('maintenance');
  if target is null then
   insert into pms_private.platform_notices(kind, es, en, starts_at, ends_at, created_by)
    values (command->>'kind', trim(command->>'es'), trim(coalesce(command->>'en', '')), coalesce((command->>'startsAt')::timestamptz, now()), (command->>'endsAt')::timestamptz, auth.uid()) returning id into made;
  else
   update pms_private.platform_notices set active = coalesce((command->>'active')::boolean, active) where id = target returning id into made;
   if made is null then raise exception 'NOT_FOUND'; end if;
  end if;
  perform pms_private.platform_log(act, made::text, command - 'type');

 elsif act = 'staff.add' then
  perform pms_private.require_staff('owner');
  if coalesce(command->>'role', '') not in ('owner', 'support', 'maintenance') then raise exception 'VALIDATION'; end if;
  select u.id into person from auth.users u where lower(u.email) = lower(trim(command->>'email')) order by u.created_at limit 1;
  if person is null then raise exception 'NOT_FOUND'; end if;
  insert into pms_private.platform_staff(user_id, role, added_by) values (person, command->>'role', auth.uid()) on conflict (user_id) do update set role = excluded.role
   where not (platform_staff.role = 'owner' and excluded.role <> 'owner' and (select count(*) from pms_private.platform_staff o where o.role = 'owner') = 1);
  if not found then raise exception 'LAST_OWNER'; end if;
  perform pms_private.platform_log(act, person::text, jsonb_build_object('role', command->>'role'));

 elsif act = 'staff.remove' then
  perform pms_private.require_staff('owner');
  if target = auth.uid() then raise exception 'SELF'; end if;
  delete from pms_private.platform_staff where user_id = target;
  if not found then raise exception 'NOT_FOUND'; end if;
  -- Without a workspace of their own, the account goes too (same rule as a customer's team).
  insert into pms_private.account_purges(kind, ref) select 'user', target
   where not exists(select 1 from public.organization_members m where m.user_id = target)
   on conflict (kind, ref) do update set done_at = null, attempts = 0, next_at = now();
  perform pms_private.platform_log(act, target::text);

 elsif act = 'system.run' then
  perform pms_private.require_staff('maintenance');
  perform pms_private.platform_log(act, command->>'task');

 else raise exception 'VALIDATION';
 end if;
 return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 5. The customer's side

/** Their own conversations. Also in read-only mode: that is when help is needed. */
create function public.pms_support(org uuid, command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare kind text := coalesce(command->>'type', ''); me uuid := auth.uid(); t pms_private.support_tickets; body text := trim(coalesce(command->>'body', '')); subject text := trim(regexp_replace(coalesce(command->>'subject', ''), '\s+', ' ', 'g'));
begin
 if me is null or not pms_private.session_alive() or not exists(
  select 1 from public.organization_members m join public.organizations o on o.id = m.organization_id and o.status = 'active'
  where m.organization_id = org and m.user_id = me and m.status = 'active') then
  raise exception 'FORBIDDEN' using errcode = '42501';
 end if;
 if kind in ('create', 'reply') then
  if length(body) not between 1 and 4000 then raise exception 'VALIDATION'; end if;
  -- Enough for anyone asking for help.
  perform pg_advisory_xact_lock(hashtextextended('cala-support:' || me::text, 0));
  if (select count(*) from pms_private.support_messages where author_id = me and created_at > now() - interval '1 day') >= 40 then raise exception 'SUPPORT_LIMIT'; end if;
 end if;
 if kind = 'create' then
  if length(subject) not between 1 and 140 or coalesce(command->>'category', '') not in ('question', 'problem', 'billing', 'idea') then raise exception 'VALIDATION'; end if;
  insert into pms_private.support_tickets(workspace_id, user_id, category, subject, priority)
   values (org, me, command->>'category', subject, exists(select 1 from public.organization_subscriptions s where s.organization_id = org and s.plan_key = 'pro' and s.status = 'active')) returning * into t;
  insert into pms_private.support_messages(ticket_id, side, author_id, body) values (t.id, 'customer', me, body);
 elsif kind in ('reply', 'close', 'read') then
  select * into t from pms_private.support_tickets where id = (command->>'id')::uuid and user_id = me and workspace_id = org for update;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  if kind = 'reply' then
   insert into pms_private.support_messages(ticket_id, side, author_id, body) values (t.id, 'customer', me, body);
   update pms_private.support_tickets set status = 'open', updated_at = now() where id = t.id returning * into t;
  elsif kind = 'close' then
   update pms_private.support_tickets set status = 'closed', updated_at = now() where id = t.id returning * into t;
  end if;
 elsif kind <> 'list' then raise exception 'VALIDATION';
 end if;
 return jsonb_build_object(
  'number', t.number, 'subject', t.subject, 'category', t.category, 'workspace', (select name from public.organizations where id = org),
  'ticket', case when t.id is not null then jsonb_build_object('id', t.id, 'number', t.number, 'subject', t.subject, 'category', t.category, 'status', t.status,
    'messages', (select jsonb_agg(jsonb_build_object('id', m.id, 'side', m.side, 'body', m.body, 'at', m.created_at,
       'author', case m.side when 'staff' then split_part(pms_private.account_name(m.author_id), ' ', 1) end) order by m.created_at)
      from pms_private.support_messages m where m.ticket_id = t.id and m.side <> 'note')) end,
  'tickets', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', x.number, 'subject', x.subject, 'category', x.category, 'status', x.status, 'updatedAt', x.updated_at) order by x.updated_at desc), '[]')
   from (select * from pms_private.support_tickets where user_id = me and workspace_id = org order by updated_at desc limit 50) x));
end $$;

-- Notices travel with the sync every open panel already does: no request more.
alter function public.pms_sync(uuid, text, text) rename to pms_sync_workspace;
revoke all on function public.pms_sync_workspace(uuid, text, text) from public, anon, authenticated;
create function public.pms_sync(org uuid default null, cursor text default null, fingerprint text default null)
returns json language plpgsql stable security definer set search_path = '' as $$
declare answer json := public.pms_sync_workspace(org, cursor, fingerprint); live json;
begin
 select json_agg(json_build_object('id', n.id, 'kind', n.kind, 'es', n.es, 'en', n.en) order by n.created_at desc) into live
  from pms_private.platform_notices n where n.active and n.starts_at <= now() and (n.ends_at is null or n.ends_at > now());
 if live is null then return answer; end if;
 return (left(rtrim(answer::text), -1) || ',"notices":' || live::text || '}')::json;
end $$;

-- Every 15 minutes: also the trace that the scheduled work is alive.
create or replace function public.pms_service_housekeeping() returns void
language sql security definer set search_path = '' as $$
 delete from pms_private.workspace_log where at < now() - interval '26 hours';
 delete from public.idempotency_keys where created_at < now() - interval '30 days';
 delete from public.billing_events where received_at < now() - interval '90 days';
 delete from pms_private.platform_audit where created_at < now() - interval '2 years';
 insert into pms_private.platform_state(key, at) values ('housekeeping', now()) on conflict (key) do update set at = now();
$$;

/** The first owner (scripts/platform-owner.mjs). Afterwards the panel invites people. */
create function public.pms_service_platform_bootstrap(address text) returns text
language plpgsql security definer set search_path = '' as $$
declare person uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended('cala-platform-bootstrap', 0));
 select u.id into person from auth.users u where lower(u.email) = lower(trim(address)) order by u.created_at limit 1;
 if person is null then return 'missing'; end if;
 if exists(select 1 from pms_private.platform_staff where role = 'owner' and user_id <> person) then return 'taken'; end if;
 insert into pms_private.platform_staff(user_id, role) values (person, 'owner') on conflict (user_id) do update set role = 'owner';
 return 'ok';
end $$;
revoke all on function public.pms_service_platform_bootstrap(text) from public, anon, authenticated;
grant execute on function public.pms_service_platform_bootstrap(text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Grants: staff and customers call with their own session; the functions decide.
do $$ declare fn text; begin
 foreach fn in array array['platform_me()','platform_read(text,jsonb)','platform_write(jsonb)','pms_support(uuid,jsonb)','pms_sync(uuid,text,text)'] loop
  execute format('revoke all on function public.%s from public, anon', fn);
  execute format('grant execute on function public.%s to authenticated', fn);
 end loop;
end $$;
revoke execute on all functions in schema pms_private from public;
revoke all on function pms_private.staff_role(), pms_private.require_staff(text[]), pms_private.account_name(uuid), pms_private.account_email(uuid),
 pms_private.customer_state(text, public.organization_subscriptions), pms_private.customer_rows(uuid), pms_private.ticket_row(pms_private.support_tickets),
 pms_private.platform_system(), pms_private.platform_log(text, text, jsonb), pms_private.forget_workspace() from anon, authenticated;
