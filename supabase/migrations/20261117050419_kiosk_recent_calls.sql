-- Kiosk "Call history" screen (owner's request, 2026-11-17): the logged-in
-- student's own calls of the last 7 days, like the parent app's recent calls.
-- Read-only. Works only for an open student session on THIS kiosk (the same
-- check as kiosk_mark_notices_read). Shows calls made from any kiosk.
-- For each call: who was called (contact names, in the order they were rung),
-- audio/video, when it started, what happened, how long it was connected
-- (seconds) and the tokens it cost.
--   outcome: answered | missed | declined | cancelled | ringing

create or replace function public.kiosk_recent_calls(p_session_id uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_student uuid;
begin
  select ks.student_id into v_student
    from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid() and ks.ended_at is null;
  if not found then
    raise exception 'Session ended. Please log in again.';
  end if;

  return (
    select coalesce(json_agg(x order by x.created_at desc), '[]'::json)
      from (
        select c.id as call_id,
               c.call_type,
               c.created_at,
               case
                 when c.connected_at is not null then 'answered'
                 when c.status in ('ringing', 'connected') then 'ringing'
                 when c.end_reason = 'declined' then 'declined'
                 when c.status = 'missed' then 'missed'
                 else 'cancelled'
               end as outcome,
               case when c.connected_at is null then 0
                    else greatest(0, floor(extract(epoch from (
                           coalesce(c.ended_at, now()) - c.connected_at))))::int
               end as seconds,
               coalesce(c.tokens_charged, 0) as tokens,
               (select string_agg(coalesce(sc.contact_name, 'Contact ' || cp.contact_slot), ', '
                                  order by cp.invited_at)
                  from public.call_participants cp
                  left join public.student_contacts sc
                    on sc.student_id = c.student_id and sc.slot = cp.contact_slot
                 where cp.call_id = c.id) as names
          from public.calls c
         where c.student_id = v_student
           and c.created_at > now() - interval '7 days'
         order by c.created_at desc
         limit 100
      ) x
  );
end;
$$;

revoke execute on function public.kiosk_recent_calls(uuid) from public, anon;
grant execute on function public.kiosk_recent_calls(uuid) to authenticated;
