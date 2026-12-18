-- Kiosk card login (2026-12-12).
--
-- Students can log in at a kiosk by putting their student card (the same card
-- used for recharge, student_cards.card_uid) in the slot behind the phone.
-- Switchable per kiosk with kiosks.login_mode:
--   'id'          typed student ID only: exactly the old behaviour (default)
--   'card'        card only; typed ID login is refused
--   'id_or_card'  both
-- Going back to the old system = set the kiosk to 'id' in the Super app.
-- Nothing here changes how an 'id' kiosk behaves.

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
alter table public.kiosks
  add column login_mode text not null default 'id'
  check (login_mode in ('id', 'card', 'id_or_card'));
-- kiosks has column-by-column read rights: the Super app shows this one.
grant select (login_mode) on public.kiosks to authenticated;

-- How a session was opened ('id' or 'card'), for history and support.
alter table public.kiosk_sessions
  add column login_via text not null default 'id'
  check (login_via in ('id', 'card'));

-- New end reason: the card was taken out of the slot.
alter table public.kiosk_sessions drop constraint kiosk_sessions_end_reason_check;
alter table public.kiosk_sessions add constraint kiosk_sessions_end_reason_check
  check (end_reason in ('logout', 'timeout', 'new_login', 'blocked', 'other_kiosk', 'card_removed'));


-- ---------------------------------------------------------------------
-- 2. kiosk_status: same as before (20261116083915_kiosk_unlock_pin.sql),
--    plus login_mode, so a change reaches the phone within a minute.
-- ---------------------------------------------------------------------
create or replace function public.kiosk_status(p_app_version text default null)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk public.kiosks;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    return json_build_object('paired', false);
  end if;
  update public.kiosks
     set last_seen_at = now(),
         app_version = coalesce(nullif(trim(p_app_version), ''), app_version)
   where id = v_kiosk.id;
  return json_build_object('paired', true, 'kiosk_id', v_kiosk.id,
                           'kiosk_name', v_kiosk.name, 'enabled', v_kiosk.is_enabled,
                           'unlock_pin_hash', v_kiosk.unlock_pin_hash,
                           'login_mode', v_kiosk.login_mode);
end;
$$;


-- ---------------------------------------------------------------------
-- 3. Typed ID login: same as before (20261201142558_campus_wording.sql),
--    plus ONE guard: refused at a 'card' kiosk.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_student_login(p_student_code text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_kiosk   public.kiosks;
  v_student public.students;
  v_session uuid;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    raise exception 'This phone is not a registered kiosk';
  end if;
  if not v_kiosk.is_enabled then
    raise exception 'This kiosk is switched off. Please see the operator.';
  end if;
  -- New (card login): a card-only kiosk doesn't take typed IDs.
  if v_kiosk.login_mode = 'card' then
    raise exception 'This kiosk uses card login. Please put your card in the slot.';
  end if;

  select * into v_student from public.students
   where student_code = upper(regexp_replace(coalesce(p_student_code, ''), '\s', '', 'g'))
     and deleted_at is null
   for update;  -- two kiosks logging in the same ID at the same moment wait for each other
  if not found then
    raise exception 'ID not found. Check the number on your ID card.';
  end if;
  if v_student.is_blocked then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  -- New: only at kiosks of the student's own zone.
  if v_kiosk.operator_id is null or v_student.zone_id is null
     or v_student.zone_id <> v_kiosk.operator_id then
    raise exception 'This ID can''t be used at this kiosk. Please use a kiosk in your own campus, or see the operator.';
  end if;

  -- In a call at another kiosk → don't log in (and don't end that call).
  if exists (select 1 from public.calls
              where student_id = v_student.id and status in ('ringing', 'connected')
                and kiosk_id <> v_kiosk.id) then
    raise exception 'This ID is in a call at another kiosk right now. Please try again after the call ends.';
  end if;

  -- Only one student at a time on THIS kiosk.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'new_login'
   where kiosk_id = v_kiosk.id and ended_at is null;

  -- Only one kiosk at a time for THIS student: end the session elsewhere.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'other_kiosk'
   where student_id = v_student.id and ended_at is null;

  insert into public.kiosk_sessions (kiosk_id, student_id)
  values (v_kiosk.id, v_student.id)
  returning id into v_session;

  update public.kiosks set last_seen_at = now() where id = v_kiosk.id;

  return json_build_object('session_id', v_session) :: jsonb
         || public.kiosk_student_view(v_student.id) :: jsonb;
end;
$function$;


-- ---------------------------------------------------------------------
-- 4. Card login.
--    Answers {ok:false, message} instead of raising, so the failed-try
--    rows for the limit are kept (a raise would roll them back).
--    On success: {ok:true, session_id, ...same fields as ID login}.
-- ---------------------------------------------------------------------
create function public.kiosk_card_login(p_uid text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk   public.kiosks;
  v_card    public.student_cards;
  v_student public.students;
  v_uid     text := public.normalize_card_uid(p_uid);
  v_key     text;
  v_session uuid;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    return jsonb_build_object('ok', false, 'message', 'This phone is not a registered kiosk');
  end if;
  if not v_kiosk.is_enabled then
    return jsonb_build_object('ok', false, 'message', 'This kiosk is switched off. Please see the operator.');
  end if;
  if v_kiosk.login_mode = 'id' then
    return jsonb_build_object('ok', false, 'message', 'This kiosk uses ID login. Please type your ID.');
  end if;

  -- At most 20 unknown/refused cards per kiosk in 10 minutes.
  v_key := 'kiosk-card:' || v_kiosk.id;
  if not public.throttle_ok(v_key, 20, interval '10 minutes', true) then
    return jsonb_build_object('ok', false,
      'message', 'Too many wrong cards. Please wait 10 minutes, or see the operator.');
  end if;

  if v_uid !~ '^[0-9A-F]{8}([0-9A-F]{6})?$' then
    perform public.throttle_note(v_key, false);
    return jsonb_build_object('ok', false, 'message', 'Card not read properly. Please take it out and put it in again.');
  end if;

  select * into v_card from public.student_cards where card_uid = v_uid;
  if not found or v_card.student_id is null then
    perform public.throttle_note(v_key, false);
    return jsonb_build_object('ok', false, 'message', 'This card is not registered. Please see the campus office.');
  end if;
  if v_card.status = 'blocked' then
    perform public.throttle_note(v_key, false);
    return jsonb_build_object('ok', false, 'message', 'This card is blocked. Please see the campus office.');
  end if;

  select * into v_student from public.students
   where id = v_card.student_id and deleted_at is null
   for update;  -- same as ID login: two kiosks at the same moment wait for each other
  if not found then
    perform public.throttle_note(v_key, false);
    return jsonb_build_object('ok', false, 'message', 'This card is not registered. Please see the campus office.');
  end if;
  if v_student.is_blocked then
    perform public.throttle_note(v_key, false);
    return jsonb_build_object('ok', false, 'message', 'This ID is blocked. Please see the operator.');
  end if;

  if v_kiosk.operator_id is null or v_student.zone_id is null
     or v_student.zone_id <> v_kiosk.operator_id then
    perform public.throttle_note(v_key, false);
    return jsonb_build_object('ok', false,
      'message', 'This card can''t be used at this kiosk. Please use a kiosk in your own campus, or see the operator.');
  end if;

  if exists (select 1 from public.calls
              where student_id = v_student.id and status in ('ringing', 'connected')
                and kiosk_id <> v_kiosk.id) then
    return jsonb_build_object('ok', false,
      'message', 'This card is in a call at another kiosk right now. Please try again after the call ends.');
  end if;

  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'new_login'
   where kiosk_id = v_kiosk.id and ended_at is null;

  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'other_kiosk'
   where student_id = v_student.id and ended_at is null;

  insert into public.kiosk_sessions (kiosk_id, student_id, login_via)
  values (v_kiosk.id, v_student.id, 'card')
  returning id into v_session;

  update public.kiosks set last_seen_at = now() where id = v_kiosk.id;
  perform public.throttle_note(v_key, true);

  return jsonb_build_object('ok', true, 'session_id', v_session)
         || public.kiosk_student_view(v_student.id) :: jsonb;
end;
$$;


-- ---------------------------------------------------------------------
-- 5. Logout: same as before (20261115110043_kiosk_access.sql), plus the
--    reason 'card_removed' (owner 2026-12-12: card taken out = the call
--    ends at once too). The call is ended here, on the server, through the
--    normal end_call(), so it ends even if the kiosk's call screen is gone.
-- ---------------------------------------------------------------------
create or replace function public.kiosk_student_logout(p_session_id uuid, p_reason text default 'logout')
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_call uuid;
begin
  if p_reason = 'card_removed' then
    for v_call in
      select c.id from public.calls c
        join public.kiosk_sessions ks on ks.id = p_session_id
        join public.kiosks k on k.id = ks.kiosk_id
       where k.auth_user_id = auth.uid() and ks.ended_at is null
         and c.kiosk_id = ks.kiosk_id and c.student_id = ks.student_id
         and c.status in ('ringing', 'connected')
    loop
      perform public.end_call(v_call, 'hung_up');
    end loop;
  end if;

  update public.kiosk_sessions ks
     set ended_at = now(),
         end_reason = case when p_reason in ('timeout', 'card_removed') then p_reason else 'logout' end
    from public.kiosks k
   where ks.id = p_session_id and k.id = ks.kiosk_id
     and k.auth_user_id = auth.uid() and ks.ended_at is null;
end;
$$;


-- ---------------------------------------------------------------------
-- 6. Super app: choose a kiosk's login method.
-- ---------------------------------------------------------------------
create function public.set_kiosk_login_mode(p_kiosk_id uuid, p_mode text)
returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change how students log in';
  end if;
  if p_mode is null or p_mode not in ('id', 'card', 'id_or_card') then
    raise exception 'Please choose ID only, Card only, or ID or card';
  end if;
  update public.kiosks set login_mode = p_mode where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return p_kiosk_id;
end;
$$;


-- ---------------------------------------------------------------------
-- 7. Who may call what (create or replace keeps the old grants)
-- ---------------------------------------------------------------------
revoke execute on function public.kiosk_card_login(text) from public, anon;
revoke execute on function public.set_kiosk_login_mode(uuid, text) from public, anon;
grant execute on function public.kiosk_card_login(text) to authenticated;
grant execute on function public.set_kiosk_login_mode(uuid, text) to authenticated;
