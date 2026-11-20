-- Insights: one zone filter for every chart, several zones at once (2026-11-20, owner).
-- Both Insights functions take p_zones uuid[]: null or empty = all zones (the default).
-- With zones chosen:
--   recharges, undos, contact fees  → made by those zones (staff_id)
--   calls, tokens, kiosks, hours    → at kiosks that belong to those zones now (kiosks.operator_id)
--   zone list                       → only those zones
--   "all students" (spend card)     → students who had logged in at those zones' kiosks by that day
-- Replaces super_insights(date, date) and super_spend_per_student(date, date, uuid).

drop function if exists public.super_insights(date, date);
drop function if exists public.super_spend_per_student(date, date, uuid);

create function public.super_insights(p_from date, p_to date, p_zones uuid[] default null)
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
    select c.kiosk_id, c.tokens_charged, c.connected_at,
           case when c.is_conference then 'conference' else c.call_type end as kind,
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
  by_kind as (
    select k.kind, k.ord,
           count(c.kind) as calls,
           count(c.connected_at) as answered,
           round(coalesce(sum(c.talk_minutes), 0)) as talk_minutes,
           coalesce(sum(c.tokens_charged), 0) as tokens
      from (values ('audio', 1), ('video', 2), ('conference', 3)) as k(kind, ord)
      left join calls c on c.kind = k.kind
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
revoke execute on function public.super_insights(date, date, uuid[]) from public, anon;
grant execute on function public.super_insights(date, date, uuid[]) to authenticated;

create function public.super_spend_per_student(p_from date, p_to date, p_zones uuid[] default null)
returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_last  date := least(coalesce(p_to, v_today), v_today);
  v_first date := coalesce(p_from, v_last);
  v_all   boolean := coalesce(cardinality(p_zones), 0) = 0;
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
  v_from  := v_first::timestamp at time zone 'Asia/Kolkata';
  v_until := (v_last + 1)::timestamp at time zone 'Asia/Kolkata';

  with
  days as (
    select d as day,
           (d + 1)::timestamp at time zone 'Asia/Kolkata' as day_end
      from generate_series(0, v_last - v_first) as i
      cross join lateral (select v_first + i as d) x
  ),
  zone_kiosks as (
    select k.id from public.kiosks k where v_all or k.operator_id = any(p_zones)
  ),
  calls as (
    select c.student_id, c.tokens_charged,
           (c.created_at at time zone 'Asia/Kolkata')::date as day
      from public.calls c
     where c.created_at >= v_from and c.created_at < v_until
       and (v_all or c.kiosk_id in (select id from zone_kiosks))
  ),
  -- First login of each student at these zones' kiosks (only needed when zones are chosen).
  zone_students as (
    select s.student_id, min(s.started_at) as first_seen
      from public.kiosk_sessions s
     where not v_all and s.kiosk_id in (select id from zone_kiosks)
     group by s.student_id
  ),
  per_day as (
    select d.day,
           coalesce((select sum(c.tokens_charged) from calls c where c.day = d.day), 0) as tokens,
           (select count(distinct c.student_id) from calls c where c.day = d.day) as callers,
           case when v_all then
             (select count(*) from public.students st
               where st.created_at < d.day_end
                 and (st.deleted_at is null or st.deleted_at >= d.day_end))
           else
             (select count(*) from zone_students z where z.first_seen < d.day_end)
           end as registered
      from days d
  )
  select json_build_object(
    'from_day', v_first,
    'to_day', v_last,
    'zones', case when v_all then null else to_json(p_zones) end,
    'per_day', (select json_agg(per_day order by day) from per_day)
  ) into v_result;

  return v_result;
end;
$$;
revoke execute on function public.super_spend_per_student(date, date, uuid[]) from public, anon;
grant execute on function public.super_spend_per_student(date, date, uuid[]) to authenticated;
