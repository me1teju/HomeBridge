-- Every deliberate difference from the Supabase database, and nothing else.

-- ---- 1. Vault: the campus PIN key now comes from the server ----
-- The server sets app.zone_pin_key (from ZONE_PIN_MASTER_KEY) on the
-- transactions that need it, so the key is never stored in the database.
create or replace function public.zone_pin_key() returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text := current_setting('app.zone_pin_key', true);
begin
  if coalesce(v_key, '') = '' then
    -- An internal fault, not the user's: apps show the general message.
    raise exception using errcode = 'internal_error', message = 'app.zone_pin_key is not set';
  end if;
  return v_key;
end;
$$;

-- ---- 2. pg_net to the push function: queue for the Rust worker ----
create or replace function public.request_push(p_body jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.push_outbox (kind, ref_id, available_at)
  values (p_body ->> 'kind', p_body ->> 'id',
          -- The setup test rings 8 s later, so the parent can lock the phone.
          now() + case when p_body ->> 'kind' = 'test_call' then interval '8 seconds'
                       else interval '0' end);
  perform pg_notify('push_outbox', '');
end;
$$;

-- ---- 3. Supabase Realtime: tell the server's WebSocket hub ----
create or replace function public.ping_kiosk_on_student_notice() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_session uuid;
begin
  if new.recipient <> 'student' then
    return new;
  end if;
  for v_session in
    select s.id from public.kiosk_sessions s
     where s.student_id = new.student_id and s.ended_at is null
  loop
    perform pg_notify('kiosk_events', json_build_object('type', 'notice', 'session_id', v_session)::text);
  end loop;
  return new;
end;
$$;

-- ---- 4. The billing tick: the server closes rooms itself ----
-- Unchanged except that the request to the close-rooms function is gone; the
-- server reads rooms_to_close() after each tick.
CREATE OR REPLACE FUNCTION public.bill_all_calls()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id uuid;
  v_at timestamptz;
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

  -- New: the kiosk dropped out and didn't come back within the grace.
  for v_id, v_at in select id, kiosk_left_at from public.calls
                     where status in ('ringing', 'connected')
                       and kiosk_left_at < now() - public.call_leave_grace() loop
    perform public.end_call_at(v_id, 'hung_up', v_at);
  end loop;

  -- New: a parent dropped out and didn't come back within the grace.
  for v_id in select distinct cp.call_id from public.call_participants cp
                join public.calls c on c.id = cp.call_id
               where c.status = 'connected' and cp.left_at is null
                 and cp.left_pending_at < now() - public.call_leave_grace() loop
    select max(left_pending_at) into v_at from public.call_participants
     where call_id = v_id and left_at is null
       and left_pending_at < now() - public.call_leave_grace();
    -- First charge any minute that started before they dropped (it's still owed).
    perform public.bill_call(v_id);
    update public.call_participants
       set left_at = left_pending_at, left_pending_at = null
     where call_id = v_id and left_at is null
       and left_pending_at < now() - public.call_leave_grace();
    if not exists (select 1 from public.call_participants
                    where call_id = v_id and joined_at is not null and left_at is null) then
      perform public.end_call_at(v_id, 'parent_left', v_at);
    end if;
  end loop;

  for v_id in select id from public.calls where status = 'connected' loop
    perform public.bill_call(v_id);
  end loop;
end;
$function$;

drop function public.internal_fn_headers();
drop function public.internal_fn_secret();

-- ---- 5. Who the server logs in as ----
-- hb_app has no rights of its own on the app's data: it must switch role for
-- each request. It works the new account tables and the push queue directly.
do $$
declare
  v_role text;
begin
  begin
    if not exists (select from pg_roles where rolname = 'hb_app') then
      create role hb_app nologin;
    end if;
  exception when duplicate_object or unique_violation then
    null;
  end;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    begin
      if not pg_has_role('hb_app', v_role, 'member') then
        execute format('grant %I to hb_app with inherit false, set true', v_role);
      end if;
    exception when unique_violation or internal_error then
      null;  -- another database granted it at the same moment
    end;
  end loop;
end $$;
grant usage on schema public, extensions to hb_app;
grant select, insert, update, delete on public.users, public.refresh_sessions,
  public.otp_codes, public.mfa_factors, public.push_outbox to hb_app;
grant usage, select on sequence public.otp_codes_id_seq, public.push_outbox_id_seq to hb_app;

-- Supabase's service role ignored row level security. Here it gets a policy
-- instead, so no special server privilege is needed.
do $$
declare
  v_table text;
begin
  for v_table in
    select relname from pg_class
     where relnamespace = 'public'::regnamespace and relkind = 'r' and relrowsecurity
  loop
    execute format('create policy server on public.%I for all to service_role using (true) with check (true)', v_table);
  end loop;
end $$;

-- New objects start with no rights for the apps, as before.
alter default privileges revoke execute on functions from public;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- ---- 6. New: tell the kiosk at once when its call changes ----
-- The kiosk used to ask every two seconds. It still may; this saves the wait.
create function public.ping_kiosk_on_call() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_call uuid;
  v_session uuid;
begin
  if tg_table_name = 'calls' then
    v_call := new.id;
  else
    v_call := new.call_id;
  end if;
  select session_id into v_session from public.calls where id = v_call;
  if v_session is not null then
    perform pg_notify('kiosk_events',
      json_build_object('type', 'call_status', 'session_id', v_session, 'call_id', v_call)::text);
  end if;
  return null;
end;
$$;
create trigger calls_ping_kiosk after insert or update of status on public.calls
  for each row execute function public.ping_kiosk_on_call();
create trigger call_participants_ping_kiosk after insert or update of outcome, left_at
  on public.call_participants for each row execute function public.ping_kiosk_on_call();

-- ---- 7. The settings rows Supabase's migrations inserted ----
insert into public.token_settings default values;
insert into public.recharge_limits (notify_at, stop_at) values (5000, 10000);
