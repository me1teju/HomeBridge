-- Insights: average tokens a student spends per day, optionally for one zone (2026-11-20, owner).
-- Per India day (Asia/Kolkata), both ends of the range included, same limits as super_insights:
--   tokens      tokens charged for calls started that day (calls only, not contact fees)
--   callers     students who made at least one call that day (answered or not)
--   registered  students who existed that day (added by then, not deleted by then);
--               for one zone: students who had logged in at that zone's kiosks by then
-- Zone = the zone the kiosk belongs to now (kiosks.operator_id); null = all zones.
-- The app divides: tokens ÷ callers and tokens ÷ registered. Read-only, super users only.

create function public.super_spend_per_student(p_from date, p_to date, p_zone uuid default null)
returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_last  date := least(coalesce(p_to, v_today), v_today);
  v_first date := coalesce(p_from, v_last);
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
    select k.id from public.kiosks k where p_zone is null or k.operator_id = p_zone
  ),
  calls as (
    select c.student_id, c.tokens_charged,
           (c.created_at at time zone 'Asia/Kolkata')::date as day
      from public.calls c
     where c.created_at >= v_from and c.created_at < v_until
       and (p_zone is null or c.kiosk_id in (select id from zone_kiosks))
  ),
  -- First login of each student at this zone's kiosks (only needed for one zone).
  zone_students as (
    select s.student_id, min(s.started_at) as first_seen
      from public.kiosk_sessions s
     where p_zone is not null and s.kiosk_id in (select id from zone_kiosks)
     group by s.student_id
  ),
  per_day as (
    select d.day,
           coalesce((select sum(c.tokens_charged) from calls c where c.day = d.day), 0) as tokens,
           (select count(distinct c.student_id) from calls c where c.day = d.day) as callers,
           case when p_zone is null then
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
    'zone', p_zone,
    'per_day', (select json_agg(per_day order by day) from per_day)
  ) into v_result;

  return v_result;
end;
$$;
revoke execute on function public.super_spend_per_student(date, date, uuid) from public, anon;
grant execute on function public.super_spend_per_student(date, date, uuid) to authenticated;
