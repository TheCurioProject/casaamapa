-- Trial coupons: the CALA team gives some people more free days than the usual
-- 14 (src/lib/cala/plans.ts). Created and switched off in /cala/equipo/ →
-- Cupones; typed in the sign-up form ("¿Tienes un cupón?").
--
-- * Only the server reads a coupon (service_role functions), and only for a
--   workspace born in the last hour that is still on its first free trial with
--   nobody charging it. Each workspace and each person uses one coupon once.
-- * The row of the coupon is locked while it is used: two sign-ups at once
--   cannot pass its limit of uses.
-- * Staff read them with platform_coupons (support and up); only the owner
--   creates or changes one. Every change is in platform_audit.

create table pms_private.trial_coupons(
 id uuid primary key default gen_random_uuid(),
 code text not null unique check (code ~ '^[A-Z0-9-]{6,32}$'),
 trial_days integer not null check (trial_days between 15 and 90),
 max_uses integer not null check (max_uses between 1 and 1000),
 uses integer not null default 0 check (uses >= 0),
 expires_at timestamptz,
 active boolean not null default true,
 note text not null default '' check (length(note) <= 200),
 created_by uuid,
 created_at timestamptz not null default now(),
 check (uses <= max_uses)
);
create table pms_private.trial_coupon_uses(
 id uuid primary key default gen_random_uuid(),
 coupon_id uuid not null references pms_private.trial_coupons(id),
 -- Emptied when the workspace or the person is deleted; the use still counts.
 workspace_id uuid unique,
 user_id uuid unique,
 workspace text,
 trial_days integer not null,
 trial_ends_at timestamptz not null,
 created_at timestamptz not null default now()
);
create index trial_coupon_uses_coupon on pms_private.trial_coupon_uses(coupon_id, created_at desc);
alter table pms_private.trial_coupons enable row level security;
alter table pms_private.trial_coupon_uses enable row level security;
revoke all on pms_private.trial_coupons, pms_private.trial_coupon_uses from public, anon, authenticated, service_role;
create trigger refuse_truncate before truncate on pms_private.trial_coupons for each statement execute function pms_private.refuse_truncate();
create trigger refuse_truncate before truncate on pms_private.trial_coupon_uses for each statement execute function pms_private.refuse_truncate();
-- Coupons are switched off, never deleted (one by one at most).
create trigger keep_deleted after delete on pms_private.trial_coupons referencing old table as gone for each statement execute function pms_private.keep_deleted('1');

create function pms_private.forget_coupon_use() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if tg_table_name = 'organizations' then
  update pms_private.trial_coupon_uses set workspace_id = null, workspace = null where workspace_id = old.id;
 else
  update pms_private.trial_coupon_uses set user_id = null where user_id = old.id;
 end if;
 return old;
end $$;
create trigger cala_forget_coupon_use after delete on public.organizations
 for each row execute function pms_private.forget_coupon_use();
create trigger cala_forget_coupon_use after delete on auth.users
 for each row execute function pms_private.forget_coupon_use();

/** What people type, as it is kept: capitals, no spaces. */
create function pms_private.coupon_code(typed text) returns text
language sql immutable set search_path = '' as $$
 select upper(regexp_replace(coalesce(typed, ''), '\s+', '', 'g'));
$$;

/** The coupon if it can be used now. */
create function pms_private.usable_coupon(typed text) returns pms_private.trial_coupons
language sql stable security definer set search_path = '' as $$
 select c.* from pms_private.trial_coupons c
 where c.code = pms_private.coupon_code(typed) and c.active and c.uses < c.max_uses and (c.expires_at is null or c.expires_at > now());
$$;

-- ---------------------------------------------------------------------------
-- Server: check at sign-up, use when the workspace is opened.

/** Free days the coupon gives, or null. Changes nothing. */
create function public.pms_service_trial_coupon(coupon text) returns integer
language sql stable security definer set search_path = '' as $$
 select (pms_private.usable_coupon(coupon)).trial_days;
$$;

/**
 * Gives the coupon's days to a workspace that has just been opened. Never fails
 * the sign-up: it answers why not, and the workspace keeps the usual trial.
 */
create function public.pms_service_trial_coupon_redeem(coupon text, org uuid, person uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c pms_private.trial_coupons; s public.organization_subscriptions; o public.organizations; until timestamptz;
begin
 select * into c from pms_private.trial_coupons where trial_coupons.code = pms_private.coupon_code(coupon) for update;
 if c.id is null or not c.active or (c.expires_at is not null and c.expires_at <= now()) then return jsonb_build_object('ok', false, 'reason', 'INVALID'); end if;
 if c.uses >= c.max_uses then return jsonb_build_object('ok', false, 'reason', 'USED_UP'); end if;
 select * into o from public.organizations where id = org;
 select * into s from public.organization_subscriptions where organization_id = org for update;
 if o.id is null or s.organization_id is null or o.created_at < now() - interval '1 hour' or s.status <> 'trialing'
  or s.stripe_subscription_id is not null or s.mp_subscription_id is not null
  or not exists(select 1 from public.organization_members m join public.roles r on r.id = m.role_id where m.organization_id = org and m.user_id = person and r.key = 'owner') then
  return jsonb_build_object('ok', false, 'reason', 'NOT_NEW');
 end if;
 if exists(select 1 from pms_private.trial_coupon_uses u where u.workspace_id = org or u.user_id = person) then
  return jsonb_build_object('ok', false, 'reason', 'ALREADY');
 end if;
 until := greatest(coalesce(s.trial_ends_at, now()), o.created_at + make_interval(days => c.trial_days));
 update public.organization_subscriptions set trial_ends_at = until, updated_at = now() where organization_id = org;
 update pms_private.trial_coupons set uses = uses + 1 where id = c.id;
 insert into pms_private.trial_coupon_uses(coupon_id, workspace_id, user_id, workspace, trial_days, trial_ends_at)
  values (c.id, org, person, o.name, c.trial_days, until);
 insert into pms_private.platform_audit(actor_id, action, target, detail)
  values (person, 'coupon.redeem', org::text, jsonb_build_object('code', c.code, 'days', c.trial_days, 'until', until));
 return jsonb_build_object('ok', true, 'days', c.trial_days, 'until', until);
end $$;

-- ---------------------------------------------------------------------------
-- The team's panel

create function pms_private.coupon_json(c pms_private.trial_coupons) returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('id', c.id, 'code', c.code, 'days', c.trial_days, 'maxUses', c.max_uses, 'uses', c.uses,
  'expiresAt', c.expires_at, 'active', c.active, 'note', c.note, 'createdAt', c.created_at, 'author', pms_private.account_name(c.created_by),
  'state', case when not c.active then 'off' when c.expires_at is not null and c.expires_at <= now() then 'expired' when c.uses >= c.max_uses then 'used_up' else 'live' end,
  'recent', (select coalesce(jsonb_agg(jsonb_build_object('workspace', coalesce(u.workspace, 'Espacio eliminado'), 'workspaceId', u.workspace_id, 'at', u.created_at, 'until', u.trial_ends_at) order by u.created_at desc), '[]')
   from (select * from pms_private.trial_coupon_uses x where x.coupon_id = c.id order by x.created_at desc limit 20) u));
$$;

create function public.platform_coupons(command jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare act text := coalesce(command->>'type', 'list'); target uuid; made pms_private.trial_coupons; typed text; ends timestamptz;
begin
 perform pms_private.require_staff('support');
 target := case when command->>'id' ~ '^[0-9a-f-]{36}$' then (command->>'id')::uuid end;
 if act = 'list' then
  return (select coalesce(jsonb_agg(pms_private.coupon_json(c) order by c.active desc, c.created_at desc), '[]') from pms_private.trial_coupons c);
 end if;
 perform pms_private.require_staff('owner');
 ends := case when coalesce(command->>'expiresAt', '') <> '' then (command->>'expiresAt')::timestamptz end;
 if ends is not null and ends <= now() then raise exception 'VALIDATION'; end if;
 if act = 'create' then
  typed := pms_private.coupon_code(command->>'code');
  if typed !~ '^[A-Z0-9-]{6,32}$' or coalesce((command->>'days')::integer, 0) not between 15 and 90
   or coalesce((command->>'maxUses')::integer, 0) not between 1 and 1000 or length(coalesce(command->>'note', '')) > 200 then
   raise exception 'VALIDATION';
  end if;
  if exists(select 1 from pms_private.trial_coupons where code = typed) then raise exception 'COUPON_EXISTS'; end if;
  insert into pms_private.trial_coupons(code, trial_days, max_uses, expires_at, note, created_by)
   values (typed, (command->>'days')::integer, (command->>'maxUses')::integer, ends, trim(coalesce(command->>'note', '')), auth.uid()) returning * into made;
 elsif act = 'save' then
  if command ? 'maxUses' and coalesce((command->>'maxUses')::integer, 0) not between 1 and 1000 then raise exception 'VALIDATION'; end if;
  update pms_private.trial_coupons set
   active = coalesce((command->>'active')::boolean, active),
   max_uses = case when command ? 'maxUses' then greatest((command->>'maxUses')::integer, uses) else max_uses end,
   expires_at = case when command ? 'expiresAt' then ends else expires_at end
  where id = target returning * into made;
  if made.id is null then raise exception 'NOT_FOUND'; end if;
 else
  raise exception 'VALIDATION';
 end if;
 perform pms_private.platform_log('coupon.' || act, made.id::text, jsonb_build_object('code', made.code) || (command - 'type' - 'id' - 'code'));
 return pms_private.coupon_json(made);
end $$;

revoke all on function pms_private.forget_coupon_use(), pms_private.coupon_code(text), pms_private.usable_coupon(text), pms_private.coupon_json(pms_private.trial_coupons),
 public.pms_service_trial_coupon(text), public.pms_service_trial_coupon_redeem(text, uuid, uuid), public.platform_coupons(jsonb)
 from public, anon, authenticated, service_role;
grant execute on function public.pms_service_trial_coupon(text), public.pms_service_trial_coupon_redeem(text, uuid, uuid) to service_role;
grant execute on function public.platform_coupons(jsonb) to authenticated;
