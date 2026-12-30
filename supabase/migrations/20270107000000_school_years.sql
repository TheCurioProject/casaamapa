-- High season's official dates: one row per school year of Mexico (SEP), read
-- once a year by the guest-mail cron (lib/cala/seasons.ts) from September 1, four
-- months before the year it covers. Port of CALA 20261230000000_school_years for
-- Casa Amapa, without the AI reader: there is no model in this installation.

create table pms_private.school_years(
 cycle integer primary key check (cycle between 2025 and 2100),
 data jsonb check (data is null or (jsonb_typeof(data) = 'object' and length(data::text) <= 4000)),
 source text check (source = 'sep'),
 attempts integer not null default 0,
 checked_at timestamptz,
 next_at timestamptz,
 detail text check (length(detail) <= 200),
 check ((data is null) = (source is null))
);
alter table pms_private.school_years enable row level security;
revoke all on pms_private.school_years from public, anon, authenticated, service_role;
create trigger refuse_truncate before truncate on pms_private.school_years for each statement execute function pms_private.refuse_truncate();

/** The school year to look up now, or nothing. `at` is only for the tests. */
create function public.pms_service_seasons_due(force boolean default false, at timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r pms_private.school_years; c integer := extract(year from at - interval '8 months')::integer;
begin
 select * into r from pms_private.school_years where cycle = c;
 if not force and r.cycle is not null and (r.source = 'sep' or r.attempts >= 20 or r.next_at > at) then return null; end if;
 return jsonb_build_object('cycle', c, 'known', r.data is not null, 'attempts', coalesce(r.attempts, 0));
end $$;

/** What a search found. A failed one never erases what was known. */
create function public.pms_service_seasons_save(entry jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare found_data jsonb := nullif(entry->'data', 'null');
begin
 insert into pms_private.school_years as s(cycle, data, source, attempts, checked_at, next_at, detail)
  values ((entry->>'cycle')::integer, found_data, case when found_data is not null then entry->>'source' end, 1, now(),
   now() + case when found_data is null then interval '3 days' else interval '14 days' end, left(entry->>'detail', 200))
  on conflict (cycle) do update set data = coalesce(excluded.data, s.data), source = coalesce(excluded.source, s.source),
   attempts = s.attempts + 1, checked_at = excluded.checked_at, next_at = excluded.next_at, detail = excluded.detail;
end $$;

/** The school years known, for the panel. */
create function public.pms_service_seasons() returns jsonb
language sql stable security definer set search_path = '' as $$
 select coalesce(jsonb_agg(y.data order by y.cycle), '[]')
 from (select * from pms_private.school_years where data is not null order by cycle desc limit 3) y;
$$;

do $$ declare fn text; begin
 foreach fn in array array['pms_service_seasons_due(boolean, timestamptz)', 'pms_service_seasons_save(jsonb)', 'pms_service_seasons()'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', fn);
  execute format('grant execute on function public.%s to service_role', fn);
 end loop;
end $$;
