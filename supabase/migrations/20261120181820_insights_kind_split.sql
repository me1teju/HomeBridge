-- Insights: "Tokens spent, by kind of call" split by TIME, not by whole call (2026-11-20, owner).
-- Before: a call that was ever a conference put ALL its tokens and talk time under Conference.
-- Now: 10 min 1-to-1 then 5 min with a second parent → 10 min (and their tokens) under Audio/Video
-- and 5 min under Conference; the same the other way round (a parent leaving a conference).
-- A call that was both counts in both rows' "Calls". Only by_kind changes; everything else in
-- super_insights is the same as migration insights_zone_filter.

create or replace function public.super_insights(p_from date, p_to date, p_zones uuid[] default null)
returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_last  date := least(coalesce(p_to, v_today), v_today);
  v_first date := coalesce(p_from, v_last);
  v_all   boolean := coalesce(cardinality(p_zones), 0) = 0;
  v_days  integer;
  v_from  timestamptz;
  v_until timestamptz;
  v_result json;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see insights.';
  end if;
  if v_first > v_last then
    raise exception 'The start date must be on or before the end date (and not in the future).';
  end if;
  if v_last - v_first + 1 > 366 then
    raise exception 'Please choose at most 366 days.';
  end if;
  v_days  := v_last - v_first + 1;
  v_from  := v_first::timestamp at time zone 'Asia/Kolkata';
  v_until := (v_last + 1)::timestamp at time zone 'Asia/Kolkata';

  with
  days as (
    select v_first + i as day from generate_series(0, v_days - 1) as i
  ),
  zone_kiosks as (
    select k.id from public.kiosks k where v_all or k.operator_id = any(p_zones)
  ),
  rech as (
    select r.id, r.staff_id, r.amount,
           (r.created_at at time zone 'Asia/Kolkata')::date as day,
           extract(hour from r.created_at at time zone 'Asia/Kolkata')::int as hour,
           coalesce(rv.amount, 0) as reversed,
           rv.n > 0 as was_reversed
      from public.recharges r
      cross join lateral (
        select count(*) as n, sum(x.amount) as amount
          from public.recharge_reversals x where x.recharge_id = r.id
      ) rv
     where r.created_at >= v_from and r.created_at < v_until
       and (v_all or r.staff_id = any(p_zones))
  ),
  fees as (
    select (f.created_at at time zone 'Asia/Kolkata')::date as day,
           extract(hour from f.created_at at time zone 'Asia/Kolkata')::int as hour,
           f.amount - coalesce((select sum(x.amount) from public.contact_fee_reversals x
                                 where x.fee_id = f.id), 0) as net
      from public.contact_fees f
     where f.created_at >= v_from and f.created_at < v_until
       and (v_all or f.staff_id = any(p_zones))
  ),
  calls as (
    select c.id, c.kiosk_id, c.tokens_charged, c.connected_at, c.call_type, c.is_conference,
           coalesce(c.ended_at, now()) as ended_at,
           (c.created_at at time zone 'Asia/Kolkata')::date as day,
           extract(hour from c.created_at at time zone 'Asia/Kolkata')::int as hour,
           case when c.connected_at is null then 0
                else extract(epoch from coalesce(c.ended_at, now()) - c.connected_at) / 60
           end as talk_minutes
      from public.calls c
     where c.created_at >= v_from and c.created_at < v_until
       and (v_all or c.kiosk_id in (select id from zone_kiosks))
  ),
  per_day as (
    select d.day,
           coalesce((select sum(amount)   from rech  where rech.day  = d.day), 0) as recharged,
           coalesce((select sum(reversed) from rech  where rech.day  = d.day), 0) as reversed,
           coalesce((select sum(net)      from fees  where fees.day  = d.day), 0) as fees,
           coalesce((select sum(tokens_charged) from calls where calls.day = d.day), 0) as call_tokens
      from days d
  ),
  per_hour as (
    select h as hour,
           coalesce((select sum(amount)   from rech  where rech.hour  = h), 0) as recharged,
           coalesce((select sum(reversed) from rech  where rech.hour  = h), 0) as reversed,
           coalesce((select sum(net)      from fees  where fees.hour  = h), 0) as fees,
           coalesce((select sum(tokens_charged) from calls where calls.hour = h), 0) as call_tokens
      from generate_series(0, 23) as h
  ),
  -- ── Tokens and talk time by kind, split by TIME (2026-11-20, owner) ──
  -- A call can be 1-to-1 for a while and a conference for a while (a parent added, or one
  -- leaving). Each charged minute is "conference" if another parent was in the call when that
  -- minute started, else 1-to-1 (audio/video = the call's type). Talk time is split the same
  -- way: time with one parent vs two or more. When each parent was in the call comes from their
  -- meters (call_charges: participant + meter start + minutes paid); the latest meter ends at the
  -- parent's left_at (or the call's end); an older meter ends after its paid minutes (rounded up
  -- to the minute). Calls billed before per-parent meters (one meter per call, participant_id
  -- empty) use each parent's joined_at / left_at instead.
  conf as (
    select c.id, c.call_type, c.connected_at, c.ended_at from calls c
     where c.is_conference and c.connected_at is not null
  ),
  stints as (
    select cc.call_id, cc.participant_id, cc.stint_started_at as s, count(*) as n
      from public.call_charges cc
     where cc.call_id in (select id from conf) and cc.participant_id is not null
     group by cc.call_id, cc.participant_id, cc.stint_started_at
  ),
  iv as (
    select st.call_id, st.participant_id as pid, st.s,
           least(case when st.s = p.meter_started_at and p.left_at > st.s then p.left_at
                      when st.s = p.meter_started_at then cf.ended_at
                      else st.s + st.n * interval '1 minute' end,
                 cf.ended_at) as e
      from stints st
      join public.call_participants p on p.id = st.participant_id
      join conf cf on cf.id = st.call_id
    union all
    select p.call_id, p.id, p.joined_at, least(coalesce(p.left_at, cf.ended_at), cf.ended_at)
      from public.call_participants p
      join conf cf on cf.id = p.call_id
     where p.joined_at is not null
       and not exists (select 1 from public.call_charges cc
                        where cc.call_id = p.call_id and cc.participant_id is not null)
  ),
  conf_minutes as (
    select cc.call_id, cc.tokens,
           case when (select count(*) from iv
                       where iv.call_id = cc.call_id and iv.s <= x.t and x.t < iv.e
                         and (cc.participant_id is null or iv.pid <> cc.participant_id))
                     >= case when cc.participant_id is null then 2 else 1 end
                then 'conference' else cf.call_type end as kind
      from public.call_charges cc
      join conf cf on cf.id = cc.call_id
      cross join lateral (
        select case when cc.participant_id is null then cf.connected_at else cc.stint_started_at end
               + (cc.minute_number - 1) * interval '1 minute' as t
      ) x
  ),
  ev as (
    select call_id, s as at_, 1 as d from iv where iv.e > iv.s
    union all
    select call_id, e, -1 from iv where iv.e > iv.s
  ),
  sweep as (
    select ev.call_id,
           sum(ev.d) over w as active,
           extract(epoch from lead(ev.at_) over w2 - ev.at_) as secs
      from ev
    window w  as (partition by ev.call_id order by ev.at_, ev.d rows between unbounded preceding and current row),
           w2 as (partition by ev.call_id order by ev.at_, ev.d)
  ),
  parts as (
    -- 1-to-1 calls: all of it in their own kind
    select c.id as call_id, c.call_type as kind, c.tokens_charged as tokens,
           c.talk_minutes * 60 as talk_secs, c.connected_at is not null as connected
      from calls c where not c.is_conference
    union all
    -- conferences nobody answered: counted as conference calls, nothing spent
    select c.id, 'conference', 0, 0, false from calls c where c.is_conference and c.connected_at is null
    union all
    -- conferences: tokens per minute, by who was in the call
    select m.call_id, m.kind, sum(m.tokens), 0, true from conf_minutes m group by m.call_id, m.kind
    union all
    -- conferences: talk time with one parent vs two or more
    select s.call_id, case when s.active >= 2 then 'conference' else cf.call_type end, 0, sum(s.secs), true
      from sweep s join conf cf on cf.id = s.call_id
     where s.active >= 1 and s.secs > 0
     group by s.call_id, case when s.active >= 2 then 'conference' else cf.call_type end
  ),
  by_kind as (
    select k.kind, k.ord,
           count(distinct p.call_id) as calls,
           count(distinct p.call_id) filter (where p.connected) as answered,
           round(coalesce(sum(p.talk_secs), 0) / 60) as talk_minutes,
           coalesce(sum(p.tokens), 0) as tokens
      from (values ('audio', 1), ('video', 2), ('conference', 3)) as k(kind, ord)
      left join parts p on p.kind = k.kind
     group by k.kind, k.ord
  ),
  per_zone as (
    select s.id, s.full_name as name, s.login_id, s.role, s.is_active,
           count(r.id) as recharges,
           coalesce(sum(r.amount), 0) as recharged,
           count(r.id) filter (where r.was_reversed) as undos,
           coalesce(sum(r.reversed), 0) as reversed
      from public.staff s
      left join rech r on r.staff_id = s.id
     where (v_all and ((s.role = 'operator' and s.deleted_at is null) or s.id in (select staff_id from rech)))
        or (not v_all and s.id = any(p_zones))
     group by s.id
  ),
  per_kiosk as (
    select k.id, k.name, k.location, k.is_enabled, k.last_seen_at,
           z.full_name as zone_name, z.login_id as zone_login,
           count(c.day) as calls,
           count(c.connected_at) as answered,
           round(coalesce(sum(c.talk_minutes), 0)) as talk_minutes,
           coalesce(sum(c.tokens_charged), 0) as tokens
      from public.kiosks k
      left join public.staff z on z.id = k.operator_id
      left join calls c on c.kiosk_id = k.id
     where k.id in (select id from zone_kiosks)
     group by k.id, z.full_name, z.login_id
  ),
  by_hour as (
    select h as hour,
           (select count(*) from calls where calls.hour = h) as calls,
           (select count(connected_at) from calls where calls.hour = h) as answered
      from generate_series(0, 23) as h
  )
  select json_build_object(
    'now', now(),
    'days', v_days,
    'from_day', v_first,
    'to_day', v_last,
    'zones', case when v_all then null else to_json(p_zones) end,
    'money', json_build_object(
      'recharged',   (select coalesce(sum(amount), 0) from rech),
      'recharges',   (select count(*) from rech),
      'reversed',    (select coalesce(sum(reversed), 0) from rech),
      'undos',       (select count(*) from rech where was_reversed),
      'fees',        (select coalesce(sum(net), 0) from fees),
      'call_tokens', (select coalesce(sum(tokens_charged), 0) from calls),
      'per_day',  (select json_agg(per_day order by day) from per_day),
      'per_hour', (select json_agg(per_hour order by hour) from per_hour),
      'by_kind',  (select json_agg(json_build_object('kind', kind, 'calls', calls, 'answered', answered,
                                                     'talk_minutes', talk_minutes, 'tokens', tokens) order by ord)
                     from by_kind),
      'per_zone', (select coalesce(json_agg(per_zone order by recharged desc, name), '[]'::json) from per_zone)
    ),
    'kiosks', json_build_object(
      'per_kiosk', (select coalesce(json_agg(per_kiosk order by calls desc, name), '[]'::json) from per_kiosk),
      'by_hour',   (select json_agg(by_hour order by hour) from by_hour)
    )
  ) into v_result;

  return v_result;
end;
$$;
