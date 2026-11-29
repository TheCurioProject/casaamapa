-- Subscriptions charged through Mercado Pago, next to Stripe.
--
-- One charger per workspace: `provider` says who. Whoever pays with Mercado Pago
-- stays there until they cancel; new subscriptions use Stripe as soon as it is
-- configured (src/lib/cala/billing.ts decides).
--
--  * organization_subscriptions  provider, mp_subscription_id, and the plan that
--                                starts with the next charge (a smaller one).
--  * pms_private.billing_agreements  one row per Mercado Pago subscription, with
--                                what the customer accepted, when and who.
--
-- Cancelling in Mercado Pago is final and stops charging at once: access lasts
-- until the paid period ends, kept here by its date.

alter table public.organization_subscriptions
 add column provider text check (provider in ('stripe', 'mercadopago')),
 add column mp_subscription_id text unique,
 add column next_plan_key text references public.plans(key),
 add column renewal_notified_for timestamptz;
update public.organization_subscriptions set provider = 'stripe' where stripe_subscription_id is not null;

create table pms_private.billing_agreements(
 id text primary key check (length(id) between 8 and 64),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 state text not null default 'pending' check (state in ('pending', 'live', 'ended')),
 plan_key text not null references public.plans(key),
 /** What is charged each month, in cents. */
 amount_minor bigint not null check (amount_minor > 0),
 /** The bigger plan already paid for, until the first charge of the new amount. */
 prior_plan_key text references public.plans(key),
 payer_email text not null,
 /** null: charged when they authorize it. */
 first_charge_at timestamptz,
 /** The time until the first charge was already paid (not a free trial). */
 prepaid boolean not null default false,
 /** Another payment method of the same workspace: that one is cancelled first. */
 replaces text,
 /** Express consent to each amount: [{at, by, amount, text}]. */
 consents jsonb not null default '[]',
 paid_until timestamptz,
 created_at timestamptz not null default now(),
 checked_at timestamptz not null default now()
);
create index billing_agreements_org on pms_private.billing_agreements(organization_id, state);
create index billing_agreements_due on pms_private.billing_agreements(checked_at) where state <> 'ended';
-- Two subscriptions charging one workspace cannot be written, whatever happens.
create unique index billing_agreements_one_live on pms_private.billing_agreements(organization_id) where state = 'live';
alter table pms_private.billing_agreements enable row level security;
revoke all on pms_private.billing_agreements from public, anon, authenticated, service_role;
create trigger refuse_truncate before truncate on pms_private.billing_agreements for each statement execute function pms_private.refuse_truncate();

alter table pms_private.cancellations drop constraint cancellations_source_check;
alter table pms_private.cancellations add constraint cancellations_source_check check (source in ('panel', 'stripe', 'mercadopago'));

-- ---------------------------------------------------------------------------
-- 1. Rules

create or replace function pms_private.subscription_writable(org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
 select coalesce((select o.status = 'active' from public.organizations o where o.id = org), true) and coalesce((
  select case s.status
   -- Mercado Pago cancels at once: the paid period is kept by its date.
   when 'active' then s.provider is distinct from 'mercadopago' or not s.cancel_at_period_end or coalesce(s.current_period_end, now()) > now()
   -- one day of margin for the charger's own trial to become a paid period
   when 'trialing' then coalesce(s.trial_ends_at, now()) + case when s.stripe_subscription_id is not null or s.mp_subscription_id is not null and not s.cancel_at_period_end
     then interval '1 day' else interval '0' end > now()
   when 'past_due' then coalesce(s.past_due_since, s.updated_at) + interval '7 days' > now()
   -- "canceled" means it already ended (cancelling keeps it active until then)
   else false end
  from public.organization_subscriptions s where s.organization_id = org
 ), true);
$$;

/** Waiting for a smaller plan: what is added must already fit in it. */
create or replace function pms_private.plan_limits(org uuid)
returns table(max_properties integer, max_units_per_property integer)
language sql stable security definer set search_path = '' as $$
 select least(p.max_properties, n.max_properties), least(p.max_units_per_property, n.max_units_per_property)
 from public.organization_subscriptions s join public.plans p on p.key = s.plan_key
 left join public.plans n on n.key = s.next_plan_key
 where s.organization_id = org;
$$;

-- Functions that only asked about Stripe. Each replacement must match, or nothing is applied.
do $$
declare p record; def text;
begin
 for p in select * from (values
  ('public.pms_billing_overview(uuid)', $q$- 'stripe_subscription_id'$q$, $q$- 'stripe_subscription_id' - 'mp_subscription_id' - 'renewal_notified_for'$q$),
  ('public.pms_billing_overview(uuid)', 's.stripe_subscription_id is not null', 'coalesce(s.mp_subscription_id, s.stripe_subscription_id) is not null'),
  ('pms_private.sync_spec()', 'x.stripe_subscription_id is not null has_subscription', 'coalesce(x.mp_subscription_id,x.stripe_subscription_id) is not null has_subscription'),
  ('pms_private.customer_rows(uuid)', $q$'paying', s.stripe_subscription_id is not null$q$, $q$'paying', coalesce(s.mp_subscription_id, s.stripe_subscription_id) is not null, 'provider', s.provider$q$),
  ('public.platform_read(text,jsonb)', 'and s.stripe_subscription_id is not null', 'and coalesce(s.mp_subscription_id, s.stripe_subscription_id) is not null'),
  ('public.pms_service_account_overview(uuid)', $q$'subscription', s.stripe_subscription_id$q$, $q$'subscription', s.stripe_subscription_id,
    'agreements', coalesce((select jsonb_agg(a.id) from pms_private.billing_agreements a where a.organization_id = o.id and a.state <> 'ended'), '[]')$q$),
  ('public.pms_service_account_delete(uuid,uuid[],text,text)', $q$c.source = 'stripe'$q$, $q$c.source in ('stripe', 'mercadopago')$q$),
  ('public.platform_write(jsonb)', ' return public.platform_write_base(command);', $q$ -- Their charger decides for whoever pays.
 if act = 'customer.trial' and exists(select 1 from public.organization_subscriptions s
   where s.organization_id = target and s.mp_subscription_id is not null and s.status <> 'canceled') then
  perform pms_private.require_staff('support');
  raise exception 'PAYING_CUSTOMER';
 end if;
 -- Free days after leaving Mercado Pago: nobody charges them any more.
 if act = 'customer.trial' then
  perform pms_private.require_staff('support');
  update public.organization_subscriptions set mp_subscription_id = null, provider = null where organization_id = target and mp_subscription_id is not null;
 end if;
 return public.platform_write_base(command);$q$),
  ('public.pms_service_housekeeping()', ' delete from pms_private.workspace_log', $q$ -- Cancelled in Mercado Pago and its paid (or free) days are over.
 update public.organization_subscriptions s set status = 'canceled', next_plan_key = null, updated_at = now()
  where s.provider = 'mercadopago' and s.cancel_at_period_end and s.status in ('active', 'trialing', 'past_due')
   and coalesce(case when s.status = 'trialing' then s.trial_ends_at else s.current_period_end end, now()) <= now();
 delete from pms_private.workspace_log$q$)
 ) v(fn, old, new) loop
  def := pg_get_functiondef(p.fn::regprocedure);
  if position(p.old in def) = 0 then raise exception 'PATCH_NOT_FOUND: % %', p.fn, p.old; end if;
  execute replace(def, p.old, p.new);
 end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Agreements (server only)

create function pms_private.agreement_json(a pms_private.billing_agreements) returns jsonb
language sql stable set search_path = '' as $$
 select jsonb_build_object('id', a.id, 'organizationId', a.organization_id, 'state', a.state, 'plan', a.plan_key, 'amountMinor', a.amount_minor,
  'priorPlan', a.prior_plan_key, 'payerEmail', a.payer_email, 'firstChargeAt', a.first_charge_at, 'prepaid', a.prepaid, 'replaces', a.replaces,
  'paidUntil', a.paid_until, 'createdAt', a.created_at);
$$;

create function public.pms_service_agreement_open(org uuid, agreement text, plan text, amount bigint, payer text, consent text, person uuid,
 first_charge timestamptz default null, is_prepaid boolean default false, replacing text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
 if length(coalesce(consent, '')) < 40 then raise exception 'CONSENT_REQUIRED'; end if;
 insert into pms_private.billing_agreements(id, organization_id, plan_key, amount_minor, payer_email, first_charge_at, prepaid, replaces, consents)
 values (agreement, org, plan, amount, lower(payer), first_charge, is_prepaid, replacing,
  jsonb_build_array(jsonb_build_object('at', now(), 'by', person, 'amount', amount, 'text', left(consent, 2000))));
end $$;

create function public.pms_service_agreement(agreement text) returns jsonb
language sql stable security definer set search_path = '' as $$
 select pms_private.agreement_json(a) from pms_private.billing_agreements a where a.id = agreement;
$$;

/** The ones that could still charge this workspace. */
create function public.pms_service_agreements(org uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_agg(pms_private.agreement_json(a) order by a.created_at), '[]')
 from pms_private.billing_agreements a where a.organization_id = org and a.state <> 'ended';
$$;

create function public.pms_service_agreement_seen(agreement text, new_state text, paid timestamptz default null, settled boolean default false) returns void
language sql security definer set search_path = '' as $$
 update pms_private.billing_agreements a set state = case when a.state = 'ended' then 'ended' else new_state end, paid_until = coalesce(paid, a.paid_until),
  prior_plan_key = case when settled then null else a.prior_plan_key end, checked_at = now()
 where a.id = agreement;
$$;

/** Another plan on the same agreement. `prior`: the one paid until the next charge. */
create function public.pms_service_agreement_plan(agreement text, plan text, amount bigint, consent text, person uuid, prior text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
 if length(coalesce(consent, '')) < 40 then raise exception 'CONSENT_REQUIRED'; end if;
 update pms_private.billing_agreements a set plan_key = plan, amount_minor = amount, prior_plan_key = prior,
  consents = a.consents || jsonb_build_object('at', now(), 'by', person, 'amount', amount, 'text', left(consent, 2000))
 where a.id = agreement and a.state <> 'ended';
 if not found then raise exception 'NOT_FOUND'; end if;
end $$;

/** What to look at again in case a notice never arrived. */
create function public.pms_service_agreements_due(max_items integer default 3) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare taken jsonb;
begin
 with due as (
  select a.id from pms_private.billing_agreements a
  left join public.organization_subscriptions s on s.organization_id = a.organization_id and s.mp_subscription_id = a.id
  where a.state <> 'ended' and a.checked_at < now() - case
    when a.state = 'pending' then interval '2 hours'
    when a.paid_until is null and coalesce(a.first_charge_at, a.created_at) < now() then interval '1 hour'
    when s.status in ('past_due', 'incomplete') then interval '3 hours'
    when coalesce(s.current_period_end, now()) <= now() then interval '1 hour'
    else interval '20 hours' end
  order by a.checked_at limit greatest(1, least(max_items, 20)) for update of a skip locked),
 marked as (update pms_private.billing_agreements a set checked_at = now() from due where a.id = due.id returning a.id)
 select coalesce(jsonb_agg(id), '[]') into taken from marked;
 return taken;
end $$;

/**
 * The renewal notice of the Terms (at least 5 days before each charge): it goes
 * out 7 days before, once per charge. Stripe sends its own.
 */
create function public.pms_service_renewals_claim(max_items integer default 5) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare taken jsonb;
begin
 with due as (
  select s.organization_id, coalesce(case when s.status = 'trialing' then s.trial_ends_at else s.current_period_end end) at, a.amount_minor, a.plan_key
  from public.organization_subscriptions s
  join pms_private.billing_agreements a on a.id = s.mp_subscription_id and a.state = 'live'
  join public.organizations o on o.id = s.organization_id and o.status = 'active'
  where s.provider = 'mercadopago' and not s.cancel_at_period_end and s.status in ('active', 'trialing') and s.billing_email is not null
   and case when s.status = 'trialing' then s.trial_ends_at else s.current_period_end end between now() and now() + interval '7 days'
   and coalesce(s.renewal_notified_for, '-infinity') < case when s.status = 'trialing' then s.trial_ends_at else s.current_period_end end - interval '10 days'
  order by 2 limit greatest(1, least(max_items, 20)) for update of s skip locked),
 marked as (
  update public.organization_subscriptions s set renewal_notified_for = due.at from due where s.organization_id = due.organization_id
  returning s.organization_id, s.billing_email, due.at, due.amount_minor, due.plan_key)
 select coalesce(jsonb_agg(jsonb_build_object('organizationId', organization_id, 'email', billing_email, 'at', at, 'amountMinor', amount_minor, 'plan', plan_key)), '[]') into taken from marked;
 return taken;
end $$;
/** It could not be sent: try again later. */
create function public.pms_service_renewal_release(org uuid) returns void
language sql security definer set search_path = '' as $$
 update public.organization_subscriptions set renewal_notified_for = null where organization_id = org;
$$;

do $$ declare fn text; begin
 for fn in select unnest(array[
  'pms_service_agreement_open(uuid,text,text,bigint,text,text,uuid,timestamptz,boolean,text)', 'pms_service_agreement(text)', 'pms_service_agreements(uuid)',
  'pms_service_agreement_seen(text,text,timestamptz,boolean)', 'pms_service_agreement_plan(text,text,bigint,text,uuid,text)',
  'pms_service_agreements_due(integer)', 'pms_service_renewals_claim(integer)', 'pms_service_renewal_release(uuid)']) loop
  execute format('revoke all on function public.%s from public, anon, authenticated', fn);
  execute format('grant execute on function public.%s to service_role', fn);
 end loop;
end $$;
revoke all on function pms_private.agreement_json(pms_private.billing_agreements) from public, anon, authenticated, service_role;
