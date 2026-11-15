-- =====================================================================
-- Phase 5 step 2: LiveKit rooms follow the database
--  • When the server ends a call (no balance, missed, logged out...), the
--    billing job asks our "close-rooms" Edge Function to shut the LiveKit
--    room, so the call really stops even if a phone keeps it open.
--  • "room_finished" from LiveKit ends the call in the database.
--  • Old run logs of the 5-second job are deleted daily.
-- =====================================================================

create extension if not exists pg_net with schema extensions;

alter table public.calls add column room_close_requested_at timestamptz;


-- LiveKit says the room is gone: end the call (charging any started minute).
create function public.call_room_finished(p_room text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  select id into v_id from public.calls where livekit_room = p_room;
  if found then
    perform public.end_call(v_id, 'room_finished');
    update public.calls set room_closed_at = coalesce(room_closed_at, now()) where id = v_id;
  end if;
end;
$$;

-- Is this call still open? (the webhook removes anyone joining a finished call)
create function public.call_is_open(p_room text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.calls
                 where livekit_room = p_room and status in ('ringing', 'connected'));
$$;

-- Rooms of ended calls that still need shutting (for close-rooms)
create function public.rooms_to_close()
returns table (call_id uuid, room text)
language sql stable security definer set search_path = '' as $$
  select id, livekit_room from public.calls
   where status not in ('ringing', 'connected')
     and room_closed_at is null and livekit_room is not null
     and ended_at > now() - interval '1 day'
   limit 50;
$$;

create function public.mark_room_closed(p_call_id uuid)
returns void
language sql security definer set search_path = '' as $$
  update public.calls set room_closed_at = now() where id = p_call_id and room_closed_at is null;
$$;


-- The 5-second job, now also asking close-rooms to shut finished rooms.
create or replace function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '45 seconds' loop
    perform public.end_call(v_id, 'no_answer');
  end loop;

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


-- Keep only one day of job run logs.
select cron.schedule('clean-cron-log', '17 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '1 day'$$);


revoke execute on function public.call_room_finished(text) from public, anon, authenticated;
revoke execute on function public.call_is_open(text) from public, anon, authenticated;
revoke execute on function public.rooms_to_close() from public, anon, authenticated;
revoke execute on function public.mark_room_closed(uuid) from public, anon, authenticated;
grant execute on function public.call_room_finished(text) to service_role;
grant execute on function public.call_is_open(text) to service_role;
grant execute on function public.rooms_to_close() to service_role;
grant execute on function public.mark_room_closed(uuid) to service_role;
