-- Casa Amapa: the database already holds the old Prisma tables of the website
-- (units, bookings, daily_prices…). CALA creates its own public.units, so the
-- old tables move to their own schema first, untouched, before any CALA
-- migration runs. public.amapa_web_bootstrap() imports them into CALA.
--
-- Every statement is a no-op on a database without the old tables (tests, a
-- fresh project), so the migration can always run.
create schema if not exists amapa_legacy;
revoke all on schema amapa_legacy from public;
do $$
declare t text;
begin
 if exists(select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema amapa_legacy from anon'; end if;
 if exists(select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema amapa_legacy from authenticated'; end if;
 foreach t in array array['units','daily_prices','bookings','admin_users','settings','blocked_dates','sync_logs','stripe_webhook_events','_prisma_migrations'] loop
  -- CALA has its own public.units: only Prisma's (with is_whole_house) moves.
  if to_regclass('public.' || quote_ident(t)) is not null
   and (t <> 'units' or exists(select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'units' and column_name = 'is_whole_house')) then
   execute format('alter table public.%I set schema amapa_legacy', t);
  end if;
 end loop;
end $$;
