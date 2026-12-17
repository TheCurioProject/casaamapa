-- Calendar imports from the standalone CALA (2026-12-17), for Casa Amapa:
--  * the cron and "Sincronizar ahora" share one lease per calendar, and a new
--    link invalidates the download of the old one;
--  * Airbnb's "Not available" periods keep closing the apartment, now apart from
--    real bookings: never over dates CALA already has, never on a house with
--    rooms, never exported, and the host can turn them off or release one;
--  * an empty feed is confirmed for 30 minutes before opening dates;
--  * finished stays remain in the calendar.

alter table public.calendar_links
 add column manual_claimed_at timestamptz,
 add column closed_dates boolean not null default true,
 add column empty_since timestamptz;
alter table public.ical_events add column closed_mark boolean not null default false;
create index if not exists ical_events_block on public.ical_events(block_id) where block_id is not null;

create function pms_private.reset_calendar_lease() returns trigger
language plpgsql set search_path = '' as $$
begin
 new.claimed_at := null;
 new.content_hash := null;
 new.applied_at := null;
 new.last_sync_at := null;
 -- Another calendar on purpose: an empty one is taken at its word.
 if new.url is distinct from old.url then new.empty_since := '-infinity'; end if;
 return new;
end $$;
revoke all on function pms_private.reset_calendar_lease() from public,anon,authenticated;
create trigger reset_calendar_lease before update of url on public.calendar_links
 for each row execute function pms_private.reset_calendar_lease();

create function pms_private.claim_calendar_links(max_items integer, every_seconds integer, only_link uuid, expected_url text) returns jsonb
language sql security definer set search_path = '' as $$
 with due as (
  select l.id from public.calendar_links l
  where (l.claimed_at is null or l.claimed_at < clock_timestamp() - interval '2 minutes')
   and pms_private.subscription_writable(l.organization_id)
   and (case when only_link is not null then l.id = only_link and
        (case when expected_url is not null then l.url = expected_url
         else l.manual_claimed_at is null or l.manual_claimed_at <= statement_timestamp() - interval '1 minute' end)
        else l.last_sync_at is null or l.last_sync_at < now() - make_interval(secs => every_seconds) end)
  order by l.last_sync_at nulls first, l.id
  limit greatest(1, least(coalesce(max_items, 10), 40))
  for update of l skip locked
 ), taken as (
  update public.calendar_links l set claimed_at = clock_timestamp(),
   manual_claimed_at = case when only_link is not null and expected_url is null then clock_timestamp() else l.manual_claimed_at end
  from due where due.id = l.id returning l.*
 )
 select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'url', t.url, 'claimedAt', t.claimed_at, 'hash',
  case when t.status = 'ok' and t.conflict_count = 0 and t.applied_at > now() - interval '1 hour' then t.content_hash end)), '[]'::jsonb)
 from taken t
$$;
revoke all on function pms_private.claim_calendar_links(integer,integer,uuid,text) from public,anon,authenticated;

-- pms_service_calendar_claim and pms_service_calendar_apply_batch stay for the
-- version that is still running while this one is deployed.
create function public.pms_service_calendar_claim_leased(max_items integer, every_seconds integer default 300) returns jsonb
language sql security definer set search_path = '' as $$
 select pms_private.claim_calendar_links(max_items, every_seconds, null, null)
$$;

create function public.pms_service_calendar_claim_one(link uuid, expected_url text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare claimed jsonb; seconds_left integer;
begin
 claimed := pms_private.claim_calendar_links(1,300,link,expected_url)->0;
 if claimed is not null or expected_url is not null then return claimed; end if;
 select ceil(extract(epoch from manual_claimed_at + interval '1 minute' - statement_timestamp()))
  into seconds_left from public.calendar_links where id=link;
 if seconds_left > 0 then return jsonb_build_object('retryAfter',seconds_left); end if;
 return null;
end $$;

create function public.pms_calendar_sync_check(org uuid, prop uuid, link uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
 perform pms_private.require_access(org, 'channel.manage', prop);
 perform pms_private.require_access(org, 'inventory.write', prop);
 return exists(select 1 from public.calendar_links where id = link and organization_id = org and property_id = prop);
end $$;
revoke all on function public.pms_calendar_sync_check(uuid,uuid,uuid) from public,anon;
grant execute on function public.pms_calendar_sync_check(uuid,uuid,uuid) to authenticated;

-- Same as 20261126000000 plus the marks, the empty feed check and the history.
create or replace function public.pms_service_calendar_apply(link uuid,events jsonb,failure text) returns jsonb language plpgsql security definer set search_path='' as $$
declare l public.calendar_links;today date;ev jsonb;existing public.ical_events;bid uuid;a date;d date;
 created integer:=0;updated integer:=0;released integer:=0;kept integer:=0;echoed integer:=0;seen text[]:='{}';conflicts jsonb:='[]'::jsonb;label text;
 marks_on boolean;held integer;channel text;busy datemultirange;piece daterange;mark_event uuid;mark_block public.inventory_blocks;used uuid[]:='{}';closed integer:=0;ignored integer:=0;reached date;
begin
 select * into l from public.calendar_links where id=link for update;
 if l.id is null then raise exception 'NOT_FOUND';end if;
 if failure is not null then
  update public.calendar_links set status='error',last_error=left(failure,500),last_sync_at=now() where id=link;
  return jsonb_build_object('ok',false,'error',failure);
 end if;
 if jsonb_typeof(events) is distinct from 'array' or jsonb_array_length(events)>3000 then raise exception 'INVALID_CALENDAR';end if;
 perform pg_advisory_xact_lock(hashtextextended(l.property_id::text,0));
 select (now() at time zone p.timezone)::date into today from public.properties p where p.id=l.property_id;
 channel:=case l.provider when 'airbnb' then 'Airbnb' when 'booking' then 'Booking.com' when 'expedia' then 'Expedia' when 'vrbo' then 'Vrbo' else 'Calendario externo' end;
 label:=channel||' · reserva externa';
 -- A feed that suddenly comes back empty is confirmed for 30 minutes before
 -- every date is opened: a hiccup of the channel must not cause an overbooking.
 if jsonb_array_length(events)=0 then
  select count(*) into held from public.ical_events e join public.inventory_blocks b on b.id=e.block_id
   where e.source_calendar=l.id::text and e.organization_id=l.organization_id and b.status='active' and b.end_date>today;
  if held>=2 and (l.empty_since is null or l.empty_since>now()-interval '30 minutes') then
   update public.calendar_links set status='ok',last_error=null,last_sync_at=now(),empty_since=coalesce(empty_since,now()) where id=link;
   return jsonb_build_object('ok',true,'held',true,'events',0,'active',held,'created',0,'updated',0,'released',0,'conflicts','[]'::jsonb);
  end if;
 end if;
 for ev in select x from jsonb_array_elements(events) x where not coalesce((x->>'closed')::boolean,false) loop
  a:=(ev->>'arrival')::date;d:=(ev->>'departure')::date;
  if coalesce((ev->>'cancelled')::boolean,false) or d<=a or d<today or a>today+730 or length(coalesce(ev->>'uid',''))not between 1 and 300 then continue;end if;
  seen:=seen||(ev->>'uid');
  existing:=null;
  select * into existing from public.ical_events e where e.organization_id=l.organization_id and e.property_id=l.property_id and e.unit_id=l.unit_id and e.provider=l.provider and e.source_calendar=l.id::text and e.uid=ev->>'uid';
  if existing.id is not null and existing.retreat_echo then echoed:=echoed+1;continue;end if;
  if existing.id is null and not coalesce((ev->>'confirmed')::boolean,false) and pms_private.retreat_echo(l.id,a,d) then
   insert into public.ical_events(organization_id,property_id,unit_id,provider,source_calendar,uid,sequence,fingerprint,block_id,retreat_echo)
    values(l.organization_id,l.property_id,l.unit_id,l.provider,l.id::text,ev->>'uid',0,md5(a::text||d::text),null,true)
    on conflict(organization_id,property_id,unit_id,provider,source_calendar,uid) do update set retreat_echo=true,block_id=null;
   echoed:=echoed+1;continue;
  end if;
  if existing.id is not null and existing.block_id is not null then
   if exists(select 1 from public.inventory_blocks b where b.id=existing.block_id and (b.start_date<>a or b.end_date<>d or b.status<>'active')) then
    update public.inventory_blocks set start_date=a,end_date=d,status='active',reason=label where id=existing.block_id;updated:=updated+1;
   else kept:=kept+1;end if;
   bid:=existing.block_id;
  else
   insert into public.inventory_blocks(organization_id,property_id,unit_id,start_date,end_date,reason) values(l.organization_id,l.property_id,l.unit_id,a,d,label) returning id into bid;
   insert into public.ical_events(organization_id,property_id,unit_id,provider,source_calendar,uid,sequence,fingerprint,block_id)
    values(l.organization_id,l.property_id,l.unit_id,l.provider,l.id::text,ev->>'uid',0,md5(a::text||d::text),bid)
    on conflict(organization_id,property_id,unit_id,provider,source_calendar,uid) do update set block_id=excluded.block_id,fingerprint=excluded.fingerprint;
   created:=created+1;
  end if;
  conflicts:=conflicts||coalesce((select jsonb_agg(jsonb_build_object('code',r.confirmation_code,'arrival',ru.arrival_date,'departure',ru.departure_date,'source',r.source))
   from public.reservations r join public.reservation_units ru on ru.reservation_id=r.id
   where r.property_id=l.property_id and r.status in ('pending','confirmed','checked_in') and ru.arrival_date<d and ru.departure_date>a
    and ru.unit_id is not null and pms_private.units_conflict(l.unit_id,ru.unit_id)),'[]'::jsonb);
 end loop;
 -- Dates the channel only marks as "not available". They close the unit, but
 -- only where CALA has nothing yet: the same marks repeat the dates CALA sent.
 -- A house with rooms never takes them (they mirror the rooms it sells apart),
 -- nor does a mark that runs to the channel's one or two year horizon.
 marks_on:=l.closed_dates and not exists(select 1 from public.units u where u.parent_unit_id=l.unit_id and u.active);
 if marks_on and exists(select 1 from jsonb_array_elements(events) x where (x->>'closed')::boolean) then
  select coalesce(range_agg(s.r),'{}'::datemultirange) into busy from (
   select daterange(ru.arrival_date,ru.departure_date) r from public.reservations r join public.reservation_units ru on ru.reservation_id=r.id
    where r.property_id=l.property_id and r.status in ('pending','confirmed','checked_in','checked_out') and ru.departure_date>today-731 and ru.departure_date>ru.arrival_date
     and (ru.unit_id is not null and pms_private.units_conflict(l.unit_id,ru.unit_id)
      or ru.unit_id is null and exists(select 1 from public.units u where u.inventory_type_id=ru.inventory_type_id and u.property_id=l.property_id and pms_private.units_conflict(l.unit_id,u.id)))
   union all
   select daterange(b.start_date,b.end_date) from public.inventory_blocks b
    where b.property_id=l.property_id and b.status='active' and b.end_date>today-731 and pms_private.units_conflict(l.unit_id,b.unit_id)
     and not exists(select 1 from public.ical_events e where e.block_id=b.id and e.source_calendar=l.id::text and (e.closed_mark or not (e.uid=any(seen))))
  ) s;
 end if;
 for a,d in select (x->>'arrival')::date,(x->>'departure')::date from jsonb_array_elements(events) x
  where (x->>'closed')::boolean and not coalesce((x->>'cancelled')::boolean,false) order by 1,2 loop
  if d<=a or d<=today or a>today+730 then continue;end if;
  if not marks_on or d-today between 360 and 370 or d-today>=725 then ignored:=ignored+1;continue;end if;
  a:=greatest(a,coalesce(reached,a));reached:=greatest(d,coalesce(reached,d));
  if a>=d then continue;end if;
  for piece in select unnest(datemultirange(daterange(a,d))-busy) loop
   if upper(piece)<=today then continue;end if;
   mark_event:=null;mark_block:=null;
   -- The channel renames and trims these marks, so they are followed by dates.
   select e.id into mark_event from public.ical_events e join public.inventory_blocks b on b.id=e.block_id
    where e.source_calendar=l.id::text and e.organization_id=l.organization_id and e.closed_mark and not (e.id=any(used))
     and b.start_date<upper(piece) and b.end_date>lower(piece)
    order by least(b.end_date,upper(piece))-greatest(b.start_date,lower(piece)) desc,b.start_date limit 1;
   if mark_event is null then
    insert into public.inventory_blocks(organization_id,property_id,unit_id,start_date,end_date,reason)
     values(l.organization_id,l.property_id,l.unit_id,lower(piece),upper(piece),channel||' · fechas no disponibles') returning * into mark_block;
    insert into public.ical_events(organization_id,property_id,unit_id,provider,source_calendar,uid,sequence,fingerprint,block_id,closed_mark)
     values(l.organization_id,l.property_id,l.unit_id,l.provider,l.id::text,'closed:'||gen_random_uuid(),0,md5(piece::text),mark_block.id,true) returning id into mark_event;
    created:=created+1;
   else
    select b.* into mark_block from public.inventory_blocks b join public.ical_events e on e.block_id=b.id where e.id=mark_event;
    -- Released by hand: it stays open unless the channel closes more dates.
    if mark_block.status='released' and lower(piece)>=mark_block.start_date and upper(piece)<=mark_block.end_date then
     used:=used||mark_event;continue;
    end if;
    a:=case when mark_block.start_date<lower(piece) and lower(piece)<=today and mark_block.status='active' then mark_block.start_date else lower(piece) end;
    if (mark_block.start_date,mark_block.end_date,mark_block.status) is distinct from (a,upper(piece),'active') then
     update public.inventory_blocks set start_date=a,end_date=upper(piece),status='active' where id=mark_block.id;
     updated:=updated+1;
    else kept:=kept+1;end if;
   end if;
   used:=used||mark_event;closed:=closed+1;
  end loop;
 end loop;

 -- Finished stays leave the feed but stay in the calendar as history.
 with gone as (
  select e.id,e.block_id from public.ical_events e left join public.inventory_blocks x on x.id=e.block_id
   where e.source_calendar=l.id::text and e.organization_id=l.organization_id
    and not (case when e.closed_mark then e.id=any(used) else e.uid=any(seen) end) and (x.id is null or x.end_date>today)
 ), rel as (
  update public.inventory_blocks b set status='released' from gone where b.id=gone.block_id and b.status='active' returning b.id
 ) select count(*) into released from rel;
 delete from public.ical_events e where e.source_calendar=l.id::text and e.organization_id=l.organization_id
  and not (case when e.closed_mark then e.id=any(used) else e.uid=any(seen) end)
  and not exists(select 1 from public.inventory_blocks x where x.id=e.block_id and x.end_date<=today);
 perform pms_private.recalculate(l.property_id,today-1,today+731);
 select coalesce(jsonb_agg(distinct x),'[]'::jsonb) into conflicts from jsonb_array_elements(conflicts) x;
 update public.calendar_links set status='ok',last_error=null,last_sync_at=now(),empty_since=null,event_count=jsonb_array_length(events),block_count=cardinality(seen)-echoed+closed,conflict_count=jsonb_array_length(conflicts) where id=link;
 return jsonb_build_object('ok',true,'events',jsonb_array_length(events),'active',cardinality(seen)-echoed+closed,'closed',closed,'ignored',ignored,'created',created,'updated',updated,'released',released,'kept',kept,'echoed',echoed,'conflicts',conflicts);
end $$;

-- Saves one calendar under its lease; an unconfirmed empty feed is read in full next time.
create function public.pms_service_calendar_commit(item jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare link uuid := (item->>'id')::uuid; lease timestamptz := (item->>'claimedAt')::timestamptz;
 prop uuid; l public.calendar_links; result jsonb;
begin
 select property_id into prop from public.calendar_links where id = link;
 if prop is null or lease is null then return jsonb_build_object('ok', false, 'stale', true); end if;
 -- Same lock order as disconnecting a link.
 perform pg_advisory_xact_lock(hashtextextended(prop::text, 0));
 select * into l from public.calendar_links where id = link for update;
 if l.id is null or l.claimed_at is distinct from lease then
  return jsonb_build_object('ok', false, 'stale', true);
 end if;
 if not pms_private.subscription_writable(l.organization_id) then
  update public.calendar_links set claimed_at = null where id = link;
  return jsonb_build_object('ok', false, 'stale', true);
 end if;
 if coalesce((item->>'unchanged')::boolean, false) and l.content_hash is not null and l.content_hash = item->>'hash' then
  update public.calendar_links set last_sync_at = now(), claimed_at = null where id = link;
  return jsonb_build_object('ok', true, 'unchanged', true);
 end if;
 begin
  result := public.pms_service_calendar_apply(link, item->'events', item->>'failure');
 exception when others then
  raise warning 'calendar % not saved: % %', link, sqlstate, sqlerrm;
  result := public.pms_service_calendar_apply(link, null, 'No pudimos guardar el calendario. Se intentará de nuevo.');
 end;
 update public.calendar_links set claimed_at = null,
  content_hash = case when (result->>'ok')::boolean and not coalesce((result->>'held')::boolean, false) then item->>'hash' else null end,
  applied_at = case when (result->>'ok')::boolean then now() else applied_at end
 where id = link;
 return result;
end $$;


create function public.pms_service_calendar_apply_leased_batch(items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare item jsonb; r jsonb; ok integer := 0; failed integer := 0; same integer := 0;
begin
 for item in
  select x.value from jsonb_array_elements(items) x
  left join public.calendar_links l on l.id = (x.value->>'id')::uuid
  order by l.property_id, l.id
 loop
  r := public.pms_service_calendar_commit(item);
  if (r->>'unchanged')::boolean then same := same + 1;
  elsif (r->>'ok')::boolean then ok := ok + 1;
  else failed := failed + 1;
  end if;
 end loop;
 return jsonb_build_object('applied', ok, 'unchanged', same, 'failed', failed);
end $$;
revoke all on function public.pms_service_calendar_claim_one(uuid,text), public.pms_service_calendar_commit(jsonb),
 public.pms_service_calendar_claim_leased(integer,integer), public.pms_service_calendar_apply_leased_batch(jsonb) from public,anon,authenticated;
grant execute on function public.pms_service_calendar_claim_one(uuid,text), public.pms_service_calendar_commit(jsonb),
 public.pms_service_calendar_claim_leased(integer,integer), public.pms_service_calendar_apply_leased_batch(jsonb) to service_role;

-- Each stay of a grouped booking has its own UID; marks of one channel are not sent to any other.
create or replace function public.pms_public_calendar(token text) returns jsonb language plpgsql security definer set search_path='' as $$
declare feed public.ical_feeds;current_day date;start_day date;end_day date;events jsonb;
begin
 if token is null or token !~ '^[a-f0-9]{64}$' then raise exception 'NOT_FOUND';end if;
 select f.* into feed from public.ical_feeds f
 join public.units u on u.id=f.unit_id and u.property_id=f.property_id and u.organization_id=f.organization_id
 join public.inventory_types t on t.id=u.inventory_type_id
 join public.properties p on p.id=f.property_id and p.organization_id=f.organization_id and p.status='active'
 join public.organizations o on o.id=f.organization_id
 join public.organization_members m on m.user_id=f.created_by and m.organization_id=f.organization_id
 join public.roles role on role.id=m.role_id
 join public.role_permissions rp on rp.role_id=m.role_id and rp.permission_key='channel.manage'
 where f.token_hash=encode(sha256(convert_to(token,'UTF8')),'hex') and f.revoked_at is null and u.active and t.active and o.status='active' and m.status='active'
 and (role.organization_id is null or role.organization_id=f.organization_id)
 and (m.all_properties or exists(select 1 from public.member_property_scopes s where s.user_id=m.user_id and s.organization_id=m.organization_id and s.property_id=f.property_id));
 if not found then raise exception 'NOT_FOUND';end if;
 select (now() at time zone p.timezone)::date into current_day from public.properties p where p.id=feed.property_id and p.organization_id=feed.organization_id;
 start_day:=current_day-730;end_day:=current_day+731;
 with stay_ranges as (
  select distinct on (r.id,ru.arrival_date,ru.departure_date)
   r.id as reservation_id, ru.id as stay_id, ru.arrival_date as arrival, ru.departure_date as departure,
   r.version as sequence, r.status in ('cancelled','no_show') as cancelled
  from public.reservations r join public.reservation_units ru on ru.reservation_id=r.id and ru.organization_id=r.organization_id and ru.property_id=r.property_id
  where r.organization_id=feed.organization_id and r.property_id=feed.property_id and r.status<>'draft' and ru.arrival_date<end_day and ru.departure_date>start_day
   and (ru.unit_id is not null and pms_private.units_conflict(feed.unit_id,ru.unit_id) or ru.unit_id is null and exists(select 1 from public.units u where u.inventory_type_id=ru.inventory_type_id and u.property_id=feed.property_id and pms_private.units_conflict(feed.unit_id,u.id)))
  order by r.id,ru.arrival_date,ru.departure_date,ru.id
 ), numbered as (
  select *, row_number() over (partition by reservation_id order by stay_id) as position from stay_ranges
 )
 select coalesce(jsonb_agg(jsonb_build_object('uid',encode(sha256(convert_to(feed.token_hash||':'||e.id::text,'UTF8')),'hex')||'@cala.local','arrival',e.arrival,'departure',e.departure,'sequence',e.sequence,'cancelled',e.cancelled,'exportable',e.exportable)),'[]'::jsonb) into events
 from (
  select case when position=1 then reservation_id else stay_id end as id,
   arrival, departure, sequence, cancelled, true as exportable
  from numbered
  union all
  select b.id,b.start_date,b.end_date,case when b.status='active' then 1 else 2 end,b.status<>'active',
   not exists(select 1 from public.ical_events e where e.block_id=b.id and e.closed_mark) and
   case when feed.provider is null then not exists(select 1 from public.ical_events e where e.block_id=b.id)
    else not exists(select 1 from public.ical_events e join public.calendar_links l on l.id::text=e.source_calendar where e.block_id=b.id and l.provider=feed.provider and l.unit_id=feed.unit_id) end
  from public.inventory_blocks b where b.organization_id=feed.organization_id and b.property_id=feed.property_id and b.start_date<end_day and b.end_date>start_day and pms_private.units_conflict(feed.unit_id,b.unit_id)
 ) e;
 if jsonb_array_length(events)>4000 then raise exception 'CALENDAR_TOO_LARGE';end if;
 return jsonb_build_object('today',current_day,'coverageStart',start_day,'coverageEnd',end_day,'events',events);
end $$;

create or replace function pms_private.connector_state(org uuid,prop uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'links',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'unitId',l.unit_id,'provider',l.provider,'host',substring(l.url from '^https://([^/?#]+)'),'status',l.status,'lastSyncAt',l.last_sync_at,'lastError',l.last_error,'eventCount',l.event_count,'blockCount',l.block_count,'conflictCount',l.conflict_count,'createdAt',l.created_at,
   'closedDates',l.closed_dates,'hasRooms',exists(select 1 from public.units u where u.parent_unit_id=l.unit_id and u.active)) order by l.created_at) from public.calendar_links l where l.organization_id=org and l.property_id=prop),'[]'::jsonb),
  'feeds',coalesce((select jsonb_agg(jsonb_build_object('unitId',f.unit_id,'provider',f.provider,'createdAt',f.created_at,'lastFetchedAt',f.last_fetched_at,'agent',f.last_fetch_agent,'fetchCount',f.fetch_count)) from public.ical_feeds f where f.organization_id=org and f.property_id=prop and f.revoked_at is null and f.provider is not null),'[]'::jsonb),
  'inbox',(select jsonb_build_object('localPart',i.local_part,'createdAt',i.created_at) from public.mail_inboxes i where i.organization_id=org and i.property_id=prop),
  'emails',coalesce((select jsonb_agg(x order by x->>'receivedAt' desc) from (select jsonb_build_object('id',e.id,'kind',e.kind,'provider',e.provider,'from',e.from_address,'subject',e.subject,'summary',e.summary,'threadId',e.thread_id,'receivedAt',e.received_at) x from public.inbound_emails e where e.organization_id=org and e.property_id=prop order by e.received_at desc limit 25) s),'[]'::jsonb),
  'outbound',(select jsonb_build_object('sent',count(*) filter(where m.status='sent'),'failed',count(*) filter(where m.status='failed'),'lastSentAt',max(m.sent_at)) from public.ota_messages m where m.organization_id=org and m.property_id=prop and m.direction='outbound')
 ) $$;

-- Turns the marks of one connection on or off.
create function public.pms_calendar_closed_dates(org uuid, prop uuid, link uuid, enabled boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare today date;
begin
 perform pms_private.require_access(org,'channel.manage',prop);
 perform pms_private.require_access(org,'inventory.write',prop);
 if not pms_private.subscription_writable(org) then raise exception 'SUBSCRIPTION_INACTIVE'; end if;
 if enabled is null then raise exception 'INVALID_COMMAND'; end if;
 perform pg_advisory_xact_lock(hashtextextended(prop::text,0));
 -- Read again on the next run, and drop a download that is under way.
 update public.calendar_links set closed_dates=enabled,content_hash=null,claimed_at=null,last_sync_at=null
  where id=link and organization_id=org and property_id=prop;
 if not found then raise exception 'NOT_FOUND'; end if;
 if not enabled then
  select (now() at time zone p.timezone)::date into today from public.properties p where p.id=prop;
  update public.inventory_blocks b set status='released' from public.ical_events e
   where e.block_id=b.id and e.source_calendar=link::text and e.organization_id=org and e.closed_mark and b.status='active' and b.end_date>today;
  delete from public.ical_events e using public.inventory_blocks b
   where b.id=e.block_id and e.source_calendar=link::text and e.organization_id=org and e.closed_mark and b.end_date>today;
  perform pms_private.recalculate(prop,today-1,today+731);
 end if;
 perform pms_private.audit(org,prop,'calendar.closed_dates',link,'calendar.closed_dates:'||gen_random_uuid()::text,jsonb_build_object('enabled',enabled));
 return jsonb_build_object('ok',true,'closedDates',enabled);
end $$;
revoke all on function public.pms_calendar_closed_dates(uuid,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.pms_calendar_closed_dates(uuid,uuid,uuid,boolean) to authenticated;
