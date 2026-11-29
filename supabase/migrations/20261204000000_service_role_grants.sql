-- Supabase projects created since 2026-05-30 no longer grant new public tables
-- to the Data API roles. CALA's server (billing webhook, team, guest mail) reads
-- and writes a few tables with the service role, so grant it explicitly instead
-- of depending on the project's "Automatically expose new tables" setting.
-- anon and authenticated are untouched: they keep only their explicit grants.
grant usage on schema public to service_role;
grant select,insert,update,delete on all tables in schema public to service_role;
grant usage,select on all sequences in schema public to service_role;
alter default privileges in schema public grant select,insert,update,delete on tables to service_role;
alter default privileges in schema public grant usage,select on sequences to service_role;
