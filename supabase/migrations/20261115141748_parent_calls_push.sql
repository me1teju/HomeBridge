-- =====================================================================
-- Phase 6 step 3: incoming calls and push notifications for parents
--  • Each parent's phone saves its push address (Firebase token).
--  • When a kiosk calls, a high-priority push makes the parent's phone ring.
--  • When the call stops ringing (answered, declined, missed, hung up),
--    another push stops the ringing.
--  • Missed-call and low-balance notifications are also pushed.
-- Pushes are sent by the "push" Edge Function, triggered from here through
-- pg_net. Every push is "claimed" once (…_push_sent_at), so asking the
-- function twice never sends twice.
-- =====================================================================

alter table public.call_participants add column push_sent_at timestamptz;
alter table public.calls             add column end_push_sent_at timestamptz;
alter table public.notifications     add column pushed_at timestamptz;


-- ---------------------------------------------------------------------
-- Parent app
-- ---------------------------------------------------------------------

-- Save this phone's push address (only the active phone gets pushes).
create function public.parent_set_push_token(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.parents set push_token = nullif(trim(p_token), '') where id = auth.uid();
  if not found then
    raise exception 'Parent account not found';
  end if;
end;
$$;

-- Calls ringing for me right now (shown when the app opens, in case a push was missed).
create function public.parent_ringing_calls()
returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
           'call_id', c.id, 'call_type', c.call_type, 'student_name', s.full_name,
           'created_at', c.created_at) order by c.created_at desc), '[]'::json)
    from public.calls c
    join public.call_participants cp on cp.call_id = c.id and cp.outcome = 'ringing'
    join public.parents p on p.phone = cp.phone and p.id = auth.uid()
    join public.students s on s.id = c.student_id
   where c.status = 'ringing';
$$;

-- Answer: checks I was invited and the call is still on; the Edge Function
-- "answer-call" then gives me my LiveKit pass. (Billing starts when I join.)
create function public.parent_answer_call(p_call_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_room   text;
  v_type   text;
  v_status text;
  v_name   text;
  v_slot   smallint;
begin
  select c.livekit_room, c.call_type, c.status, s.full_name, cp.contact_slot
    into v_room, v_type, v_status, v_name, v_slot
    from public.calls c
    join public.call_participants cp on cp.call_id = c.id
    join public.parents p on p.phone = cp.phone and p.id = auth.uid()
    join public.students s on s.id = c.student_id
   where c.id = p_call_id;
  if not found then
    raise exception 'Call not found';
  end if;
  if v_status not in ('ringing', 'connected') then
    raise exception 'This call has already ended';
  end if;
  return json_build_object('room', v_room, 'slot', v_slot, 'call_type', v_type, 'student_name', v_name);
end;
$$;

-- Decline: if nobody else is ringing or talking, the call ends ("declined").
create function public.parent_decline_call(p_call_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.call_participants cp set outcome = 'declined'
    from public.parents p
   where cp.call_id = p_call_id and cp.outcome = 'ringing'
     and p.phone = cp.phone and p.id = auth.uid();

  if not exists (select 1 from public.call_participants
                  where call_id = p_call_id
                    and (outcome = 'ringing' or (joined_at is not null and left_at is null))) then
    perform public.end_call(p_call_id, 'declined');
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- For the "push" Edge Function only: claim one push (returns nothing if
-- it was already sent or there is no one to send it to).
-- ---------------------------------------------------------------------
create function public.claim_incoming_call_push(p_participant_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.call_participants cp set push_sent_at = now()
     where cp.id = p_participant_id and cp.push_sent_at is null and cp.outcome = 'ringing'
    returning cp.call_id, cp.phone
  )
  select json_build_object('token', p.push_token, 'call_id', c.id, 'call_type', c.call_type,
                           'student_name', s.full_name)
    from claimed
    join public.calls c on c.id = claimed.call_id and c.status = 'ringing'
    join public.students s on s.id = c.student_id
    join public.parents p on p.phone = claimed.phone and p.push_token is not null;
$$;

create function public.claim_call_end_push(p_call_id uuid)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.calls set end_push_sent_at = now()
     where id = p_call_id and end_push_sent_at is null and status <> 'ringing'
    returning id, status
  )
  select json_build_object('call_id', claimed.id, 'status', claimed.status,
           'tokens', coalesce((select json_agg(p.push_token)
                                 from public.call_participants cp
                                 join public.parents p on p.phone = cp.phone and p.push_token is not null
                                where cp.call_id = claimed.id), '[]'::json))
    from claimed;
$$;

create function public.claim_notice_push(p_notification_id bigint)
returns json
language sql security definer set search_path = '' as $$
  with claimed as (
    update public.notifications set pushed_at = now()
     where id = p_notification_id and pushed_at is null and recipient = 'parent'
    returning id, kind, student_id, parent_id
  )
  select json_build_object('token', p.push_token, 'kind', claimed.kind, 'student_name', s.full_name,
                           'balance', s.balance)
    from claimed
    join public.parents p on p.id = claimed.parent_id and p.push_token is not null
    join public.students s on s.id = claimed.student_id;
$$;


-- ---------------------------------------------------------------------
-- Triggers: ask the "push" function to send (through pg_net)
-- ---------------------------------------------------------------------
create function public.request_push(p_body jsonb) returns void
language sql security definer set search_path = '' as $$
  select null::void from (select net.http_post(
    url := 'https://vcxzqnjvvjvdoxdjjrtk.supabase.co/functions/v1/push',
    body := p_body,
    headers := '{"Content-Type": "application/json"}'::jsonb
  )) x;
$$;

create function public.push_on_participant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.request_push(jsonb_build_object('kind', 'incoming_call', 'id', new.id));
  return new;
end;
$$;
create trigger call_participants_push after insert on public.call_participants
  for each row execute function public.push_on_participant();

create function public.push_on_call_end() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'ringing' and new.status <> 'ringing' then
    perform public.request_push(jsonb_build_object('kind', 'call_update', 'id', new.id));
  end if;
  return new;
end;
$$;
create trigger calls_push_on_end after update of status on public.calls
  for each row execute function public.push_on_call_end();

create function public.push_on_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.recipient = 'parent' then
    perform public.request_push(jsonb_build_object('kind', 'notice', 'id', new.id));
  end if;
  return new;
end;
$$;
create trigger notifications_push after insert on public.notifications
  for each row execute function public.push_on_notice();


-- Who may call what
revoke execute on function public.parent_set_push_token(text) from public, anon;
revoke execute on function public.parent_ringing_calls() from public, anon;
revoke execute on function public.parent_answer_call(uuid) from public, anon;
revoke execute on function public.parent_decline_call(uuid) from public, anon;
revoke execute on function public.claim_incoming_call_push(uuid) from public, anon, authenticated;
revoke execute on function public.claim_call_end_push(uuid) from public, anon, authenticated;
revoke execute on function public.claim_notice_push(bigint) from public, anon, authenticated;
revoke execute on function public.request_push(jsonb) from public, anon, authenticated;
revoke execute on function public.push_on_participant() from public, anon, authenticated;
revoke execute on function public.push_on_call_end() from public, anon, authenticated;
revoke execute on function public.push_on_notice() from public, anon, authenticated;
grant execute on function public.parent_set_push_token(text) to authenticated;
grant execute on function public.parent_ringing_calls() to authenticated;
grant execute on function public.parent_answer_call(uuid) to authenticated;
grant execute on function public.parent_decline_call(uuid) to authenticated;
grant execute on function public.claim_incoming_call_push(uuid) to service_role;
grant execute on function public.claim_call_end_push(uuid) to service_role;
grant execute on function public.claim_notice_push(bigint) to service_role;
