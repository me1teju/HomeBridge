-- Insights: any date range + tokens by kind of call (2026-11-20, owner).
-- Replaces super_insights(p_days) with super_insights(p_from, p_to): India days,
-- both ends included (Today = from today to today), at most 366 days, never past today.
-- New in the result:
--   money.per_hour  money per hour of the day (the chart used for a 1-day range)
--   money.by_kind   calls, answered, talk minutes and tokens for 1-to-1 audio,
--                   1-to-1 video and conference calls (always all three, in that order)
-- Still read-only and for super users only.

drop function if exists public.super_insights(integer);

create function public.super_insights(p_from date, p_to date)
returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_last  date := least(coalesce(p_to, v_today), v_today);
  v_first date := coalesce(p_from, v_last);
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
  ),
  fees as (
    select (f.created_at at time zone 'Asia/Kolkata')::date as day,
           extract(hour from f.created_at at time zone 'Asia/Kolkata')::int as hour,
           f.amount - coalesce((select sum(x.amount) from public.contact_fee_reversals x
                                 where x.fee_id = f.id), 0) as net
      from public.contact_fees f
     where f.created_at >= v_from and f.created_at < v_until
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
     where (s.role = 'operator' and s.deleted_at is null)
        or s.id in (select staff_id from rech)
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
revoke execute on function public.super_insights(date, date) from public, anon;
grant execute on function public.super_insights(date, date) to authenticated;
