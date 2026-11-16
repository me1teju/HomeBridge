-- Parent app home screen: "Recent calls" (last 7 days).
-- Read-only. A parent sees only calls that rang THEIR phone number
-- (same match as parent_ringing_calls: call_participants.phone = their phone).
-- For each call: student name, audio/video, when it started, what happened
-- for this parent (joined / missed / declined / ringing) and how long THIS
-- parent was in the call (seconds).

create or replace function public.parent_recent_calls()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(json_agg(x order by x.created_at desc), '[]'::json)
    from (
      select c.id as call_id,
             s.full_name as student_name,
             c.call_type,
             c.created_at,
             cp.outcome,
             case when cp.joined_at is null then 0
                  else greatest(0, floor(extract(epoch from (
                         coalesce(cp.left_at, c.ended_at, now()) - cp.joined_at))))::int
             end as seconds
        from public.calls c
        join public.call_participants cp on cp.call_id = c.id
        join public.parents p on p.phone = cp.phone and p.id = auth.uid()
        join public.students s on s.id = c.student_id
       where c.created_at > now() - interval '7 days'
       order by c.created_at desc
       limit 100
    ) x;
$$;

revoke execute on function public.parent_recent_calls() from public, anon;
grant execute on function public.parent_recent_calls() to authenticated;
