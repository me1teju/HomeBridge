-- 2026-11-17
-- 1. Ringing time back to 45 seconds (was 1 minute). RING_SECONDS in the kiosk
--    app's call.tsx must match.
-- 2. Missed-call alert ALSO when the call stops ringing before anyone answers
--    for any other reason (the student cancels, logs out, ...), not only when
--    the ringing time runs out. Only for people whose phone was still ringing:
--    someone who pressed Decline gets no alert. One alert per person per call
--    (the call leaves "ringing" only once). People added to a running
--    conference keep their own alert (on_added_participant_done), so they are
--    left out here to avoid duplicates.

create or replace function public.notify_missed_call()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- The call stopped ringing without being answered (ringing -> missed/ended).
  -- end_call() changes the call first and the participants after, so here the
  -- people who were never reached still have outcome 'ringing'.
  if old.status = 'ringing' and new.status in ('missed', 'ended') then
    insert into public.notifications (recipient, kind, student_id, parent_id, contact_slot)
    select 'parent', 'missed_call', new.student_id, p.id, cp.contact_slot
      from public.call_participants cp
      join public.parents p on p.phone = cp.phone
     where cp.call_id = new.id
       and cp.outcome in ('ringing', 'missed')
       and not cp.is_added;
  end if;
  return new;
end;
$$;

create or replace function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  -- Nobody answered within 45 seconds: missed, nothing charged.
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '45 seconds' loop
    perform public.end_call(v_id, 'no_answer');
  end loop;

  -- Someone added to a running call didn't answer within 45 seconds.
  update public.call_participants cp set outcome = 'missed'
    from public.calls c
   where c.id = cp.call_id and c.status = 'connected'
     and cp.outcome = 'ringing' and cp.invited_at < now() - interval '45 seconds';

  for v_id in select c.id from public.calls c
                join public.kiosk_sessions s on s.id = c.session_id
               where c.status in ('ringing', 'connected') and s.ended_at is not null loop
    perform public.end_call(v_id, 'session_ended');
  end loop;

  for v_id in select id from public.calls where status = 'connected' loop
    perform public.bill_call(v_id);
  end loop;

  -- Rooms to shut? Ask close-rooms (at most every 15 s per call while it fails).
  if exists (select 1 from public.calls
              where status not in ('ringing', 'connected')
                and room_closed_at is null and livekit_room is not null
                and ended_at > now() - interval '1 day'
                and (room_close_requested_at is null or room_close_requested_at < now() - interval '15 seconds')) then
    update public.calls set room_close_requested_at = now()
     where status not in ('ringing', 'connected')
       and room_closed_at is null and livekit_room is not null
       and ended_at > now() - interval '1 day';
    perform net.http_post(
      url := 'https://vcxzqnjvvjvdoxdjjrtk.supabase.co/functions/v1/close-rooms',
      body := '{}'::jsonb,
      headers := '{"Content-Type": "application/json"}'::jsonb
    );
  end if;
end;
$$;
