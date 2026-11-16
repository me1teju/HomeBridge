-- 1. A call now rings for 1 minute (was 45 seconds) before it counts as missed.
-- 2. kiosk_call_status also returns ended_at, so the kiosk can show the real
--    talk time (e.g. "3:24") on the call-ended screen.

create or replace function public.bill_all_calls()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  -- Nobody answered within 1 minute: missed, nothing charged.
  for v_id in select id from public.calls
               where status = 'ringing' and created_at < now() - interval '60 seconds' loop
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

create or replace function public.kiosk_call_status(p_call_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_call    public.calls;
  v_balance numeric(10,1);
begin
  select c.* into v_call from public.calls c
    join public.kiosks k on k.id = c.kiosk_id
   where c.id = p_call_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Call not found';
  end if;
  select balance into v_balance from public.students where id = v_call.student_id;

  return json_build_object(
    'status', v_call.status,
    'end_reason', v_call.end_reason,
    'server_now', now(),
    'connected_at', v_call.connected_at,
    'ended_at', v_call.ended_at,
    'minutes_charged', v_call.minutes_charged,
    'tokens_charged', v_call.tokens_charged,
    'rate', public.call_rate(v_call.call_type),
    'balance', v_balance,
    -- The call is paid up to this moment. If the balance can't pay the next
    -- minute, the kiosk hangs up here (and the server ends it anyway).
    'paid_until', v_call.connected_at + make_interval(secs => v_call.minutes_charged * 60),
    'can_pay_next_minute', v_balance >= public.call_rate(v_call.call_type)
  );
end;
$$;
