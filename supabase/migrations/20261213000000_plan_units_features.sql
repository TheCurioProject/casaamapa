-- Plans count units across the whole workspace, and some features are Pro only.
-- src/lib/cala/plans.ts must match.
--   Esencial  2 properties, 20 units in total.
--   Pro       5 properties, 80 units in total, at most 40 in one property.
--   Pro only  market study (importing observations) and automatic guest e-mails.
-- Workspaces without a subscription row (unmanaged) keep having no limits and
-- every feature.

alter table public.plans
 add column max_units integer check (max_units between 1 and 100000),
 add column features text[] not null default '{}';
update public.plans set max_properties = 2, max_units = 20, max_units_per_property = 20, features = '{}' where key = 'esencial';
update public.plans set max_properties = 5, max_units = 80, max_units_per_property = 40, features = '{market,guest_mail_auto}' where key = 'pro';
update public.plans set max_units = least(100000, max_properties * max_units_per_property) where max_units is null;
alter table public.plans alter column max_units set not null;

-- Waiting for a smaller plan: what is added must already fit in it.
drop function pms_private.plan_limits(uuid);
create function pms_private.plan_limits(org uuid)
returns table(max_properties integer, max_units_per_property integer, max_units integer)
language sql stable security definer set search_path = '' as $$
 select least(p.max_properties, n.max_properties), least(p.max_units_per_property, n.max_units_per_property), least(p.max_units, n.max_units)
 from public.organization_subscriptions s join public.plans p on p.key = s.plan_key
 left join public.plans n on n.key = s.next_plan_key
 where s.organization_id = org;
$$;

/** Whether the organization's current plan includes a feature (unmanaged: always). */
create function pms_private.plan_allows(org uuid, feature text) returns boolean
language sql stable security definer set search_path = '' as $$
 select coalesce((select feature = any(p.features)
  from public.organization_subscriptions s join public.plans p on p.key = s.plan_key
  where s.organization_id = org), true);
$$;

create or replace function pms_private.enforce_unit_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare per integer; total integer; used integer;
begin
 select l.max_units_per_property, l.max_units into per, total from pms_private.plan_limits(new.organization_id) l;
 if per is null then return new; end if;
 -- one lock per organization: the total counts every property
 perform pg_advisory_xact_lock(hashtextextended('cala-plan-units:' || new.organization_id::text, 0));
 select count(*) into used from public.units where property_id = new.property_id;
 if used >= per then raise exception 'PLAN_UNIT_LIMIT'; end if;
 select count(*) into used from public.units where organization_id = new.organization_id;
 if used >= total then raise exception 'PLAN_TOTAL_UNIT_LIMIT'; end if;
 return new;
end $$;

-- Market study: importing observations needs the feature (what exists stays readable).
create function pms_private.enforce_market_feature()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
 if not pms_private.plan_allows(new.organization_id, 'market') then raise exception 'PLAN_FEATURE_MARKET'; end if;
 return new;
end $$;
create trigger plan_market_feature before insert on public.market_observations
 for each row execute function pms_private.enforce_market_feature();

-- Automatic guest e-mails: nothing is scheduled, claimed by the cron or sent as
-- "auto" without the feature. Manual sends from a template keep working.
do $$
declare p record; def text;
begin
 for p in select * from (values
  ('pms_private.guest_mail_schedule(uuid,timestamptz,timestamptz)',
   $q$where t.auto_send and t.trigger<>'manual'$q$,
   $q$where t.auto_send and t.trigger<>'manual' and pms_private.plan_allows(t.organization_id,'guest_mail_auto')$q$),
  ('public.pms_guest_mail(jsonb)',
   $q$if (command->>'mode')='auto' then$q$,
   $q$if (command->>'mode')='auto' then
   if not pms_private.plan_allows(org,'guest_mail_auto') then raise exception 'PLAN_FEATURE_GUEST_MAIL';end if;$q$)
 ) v(fn, old, new) loop
  def := pg_get_functiondef(p.fn::regprocedure);
  if position(p.old in def) = 0 then raise exception 'PATCH_NOT_FOUND: % %', p.fn, p.old; end if;
  execute replace(def, p.old, p.new);
 end loop;
end $$;

revoke all on function pms_private.plan_limits(uuid), pms_private.plan_allows(uuid, text),
 pms_private.enforce_unit_limit(), pms_private.enforce_market_feature()
 from public, anon, authenticated;
