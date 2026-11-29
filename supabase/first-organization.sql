-- CALA · first organization for a NEW Supabase project.
--
-- Run ONCE in Supabase → SQL Editor, after every migration has been applied.
-- Change the four values marked "← cambia" if you want; everything can also
-- be edited later inside CALA (Inventario / Configuración).
--
-- SaaS note: customers get their own workspace by signing up on /registro.
-- Use this script only for an INTERNAL workspace without plan limits (it has
-- no row in organization_subscriptions), e.g. your demo account. Then make
-- yourself its owner:
--   insert into public.organization_members(organization_id,user_id,role_id)
--   values('<org id>', (select id from auth.users where email='tu@correo.com'),
--          (select id from public.roles where key='owner' and organization_id is null));
with settings as (
  select
    'Mi alojamiento'::text      as org_name,   -- ← cambia
    'Mi alojamiento'::text      as prop_name,  -- ← cambia
    'MXN'::char(3)              as currency,   -- ← cambia
    'America/Mexico_City'::text as timezone    -- ← cambia
),
org as (
  insert into public.organizations (name, default_currency, default_timezone)
  select org_name, currency, timezone from settings
  returning id
),
prop as (
  insert into public.properties (organization_id, name, concept, timezone, currency, onboarding_state)
  select org.id, s.prop_name, 'entire_home', s.timezone, s.currency, '{"complete":true}'
  from org, settings s
  returning id, organization_id
),
prop_settings as (
  insert into public.property_settings (property_id, organization_id)
  select id, organization_id from prop
),
unit_type as (
  insert into public.inventory_types (organization_id, property_id, name, sell_mode, max_occupancy, base_rate_minor)
  select organization_id, id, 'Unidad estándar', 'unit', 2, 100000 from prop
  returning id, organization_id, property_id
),
first_unit as (
  insert into public.units (organization_id, property_id, inventory_type_id, name)
  select organization_id, property_id, id, 'Unidad 1' from unit_type
),
rate_plan as (
  insert into public.rate_plans (organization_id, property_id, name)
  select organization_id, id, 'Tarifa flexible' from prop
)
select prop.organization_id as "CALA_ORGANIZATION_ID",
       prop.id              as "CALA_DEFAULT_PROPERTY_ID"
from prop;
