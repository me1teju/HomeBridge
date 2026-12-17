-- Cards with roll numbers (owner, 2026-12-17; step 3 of "roll numbers").
--
-- New card rules:
--   * One card = one student = one roll number, for good. "Add student" taps a card that
--     nobody has, and the server makes the roll number (next_roll_number, step 2).
--     Nobody types a student ID any more.
--   * A lost or damaged card: the student is added again as a NEW student with a new card.
--     Nothing is linked to the old card, which keeps its tokens and parents and still works.
--   * So a card is never replaced or moved again, and no tokens are ever reset.
--   * Block card (campus team for its own students, super users for all): the card stops
--     working at kiosks and for recharges, and the student's open kiosk session and any
--     call in progress end at once. Tokens stay. Never automatic.
--   * Unblock card: super users only.
--   * A card freed by deleting its student can be given to a new student (new roll number).
--   * 1 to 5 parents when adding a student (was 1 to 3).
--   * A roll number (student ID) can't be changed; the name can.
--   * The student CSV import is switched off (every student needs a card).
--
-- What changes:
--   + add_student_with_card()      new "Add student" (no student ID typed)
--   + block_card(), unblock_card() new
--   ~ card_parents_check()          1 to 5 parents
--   ~ update_student()              name only; a different ID is refused
--   ~ student_import_row()          every row refused ("switched off")
--   ~ card_events / log_card_event  + 'unblocked'
--   ~ create_student_with_card(), assign_card(), replace_card(), preview_card_change()
--       keep their names (apps installed today still call them) but only answer
--       "please update the app"; nothing they used to do can happen any more.
--   - create_student() can no longer be called by the apps (only inside the server).
-- No rows are changed. No balances are touched.


-- 1. Up to 5 parents with a new card ----------------------------------------------------
create or replace function public.card_parents_check(p_parents jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_item  jsonb;
  v_phone text;
  v_seen  text[] := '{}';
begin
  if p_parents is null or jsonb_typeof(p_parents) <> 'array' or jsonb_array_length(p_parents) = 0 then
    return public.card_fail('parents_required', 'Please add at least one parent contact (up to 5).');
  end if;
  if jsonb_array_length(p_parents) > 5 then
    return public.card_fail('invalid_parents', 'A student can have up to 5 parent contacts.');
  end if;
  for v_item in select * from jsonb_array_elements(p_parents) loop
    if coalesce(trim(v_item->>'name'), '') = '' then
      return public.card_fail('invalid_parents', 'Contact name is required');
    end if;
    v_phone := public.normalize_phone(v_item->>'phone');
    if v_phone !~ '^\+91[0-9]{10}$' then
      return public.card_fail('invalid_parents',
        format('Phone number for %s must be a 10-digit Indian mobile number', trim(v_item->>'name')));
    end if;
    if v_phone = any (v_seen) then
      return public.card_fail('invalid_parents', 'The same phone number is entered twice');
    end if;
    v_seen := v_seen || v_phone;
  end loop;
  return null;
end;
$$;


-- 2. Add student: tap a free card, name, 1-5 parents, optional recharge -----------------
--    p_zone_id: super users choose the campus; campus teams always add to their own.
--    Answers like the other card functions: {"ok": true, ...} or {"ok": false, "error", "message"}.
create function public.add_student_with_card(
  p_full_name text, p_uid text, p_parents jsonb,
  p_zone_id uuid default null, p_recharge integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller  public.staff := public.card_caller();
  v_uid     text := public.normalize_card_uid(p_uid);
  v_name    text := trim(coalesce(p_full_name, ''));
  v_zone    uuid;
  v_code    text;
  v_err     jsonb;
  v_card    public.student_cards;
  v_owner   public.students;
  v_roll    text;
  v_student public.students;
begin
  if v_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can add students.');
  end if;

  -- Which campus?
  if v_caller.role = 'super_user' then
    v_zone := p_zone_id;
    if v_zone is null then
      return public.card_fail('campus_required', 'Choose the student''s campus.');
    end if;
  else
    v_zone := v_caller.id;
  end if;
  select login_id into v_code from public.staff
   where id = v_zone and role = 'operator' and deleted_at is null;
  if v_code is null then
    return public.card_fail('campus_required', 'Campus not found.');
  end if;
  if not public.is_campus_code(v_code) then
    return public.card_fail('old_campus_id',
      format('Campus %s still has an old-style Campus ID. A super user must give it a Campus ID like MYP01 before new students can be added.', v_code));
  end if;

  if v_name = '' then
    return public.card_fail('name_required', 'Please enter the student''s name.');
  end if;
  if v_uid !~ '^[0-9A-F]{8}([0-9A-F]{6})?$' then
    return public.card_fail('invalid_card', 'This card number can''t be read. Please tap the card again.');
  end if;
  v_err := public.card_parents_check(p_parents);
  if v_err is not null then
    return v_err;
  end if;
  -- A new student has 0 tokens, so the recharge must cover any parent fees.
  v_err := public.card_fee_check(p_parents, 0, p_recharge);
  if v_err is not null then
    return v_err;
  end if;

  -- The card must be free. Lock it so two phones can't use it at the same moment.
  select * into v_card from public.student_cards where card_uid = v_uid for update;
  if v_card.status = 'blocked' then
    return public.card_fail('card_blocked',
      'This card is blocked and can''t be given to a new student. Please use another card.');
  end if;
  if v_card.student_id is not null then
    select * into v_owner from public.students where id = v_card.student_id;
    if v_caller.role = 'super_user' or v_owner.zone_id = v_caller.id then
      return public.card_fail('card_in_use',
        format('This card already belongs to %s (%s). Please use a new card.', v_owner.full_name, v_owner.student_code),
        public.card_student_json(v_owner));
    end if;
    return public.card_fail('card_in_use', 'This card already belongs to a student in another campus. Please use a new card.');
  end if;

  -- The campus's daily recharge limit (answered, not raised, so the alert is kept).
  v_err := public.card_recharge_limit_check(v_caller, p_recharge);
  if v_err is not null then
    return v_err;
  end if;

  begin
    v_roll := public.next_roll_number(v_zone);
    v_student := public.create_student(v_roll, v_name, v_zone);
    if p_recharge is not null then
      perform public.recharge_student(v_student.student_code, p_recharge);
    end if;
    perform public.card_save_parents(v_student.id, p_parents);
    perform public.card_link_checked(v_caller, v_uid, v_student.id, null);
  exception
    when unique_violation then
      return public.card_fail('not_saved', 'This card was just used on another phone. Please check and try again.');
    when others then
      return public.card_error_from(sqlerrm);
  end;

  select * into v_student from public.students where id = v_student.id;
  return jsonb_build_object('ok', true, 'card_uid', v_uid,
                            'recharged', coalesce(p_recharge, 0),
                            'fees', public.contact_fee_amount() * jsonb_array_length(p_parents))
         || public.card_student_json(v_student);
end;
$$;
revoke execute on function public.add_student_with_card(text, text, jsonb, uuid, integer) from public, anon;
grant execute on function public.add_student_with_card(text, text, jsonb, uuid, integer) to authenticated;


-- 3. Block and unblock --------------------------------------------------------------------
alter table public.card_events drop constraint card_events_event_check;
alter table public.card_events add constraint card_events_event_check
  check (event in ('given', 'moved', 'blocked', 'freed', 'unblocked'));

-- Same as 20261202134527_history_cards_contacts.sql, plus 'unblocked'.
create or replace function public.log_card_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.student_id is not null then
      perform public.card_event_add(new.card_uid, 'given', new.student_id, null, null);
    end if;
    return null;
  end if;
  if new.status = 'blocked' and old.status = 'active' then
    perform public.card_event_add(new.card_uid, 'blocked', old.student_id, null, new.blocked_reason);
  end if;
  if new.status = 'active' and old.status = 'blocked' then
    perform public.card_event_add(new.card_uid, 'unblocked', new.student_id, null, null);
  end if;
  if new.student_id is distinct from old.student_id then
    if old.student_id is null then
      perform public.card_event_add(new.card_uid, 'given', new.student_id, null, null);
    elsif new.student_id is null then
      perform public.card_event_add(new.card_uid, 'freed', old.student_id, null, null);
    else
      perform public.card_event_add(new.card_uid, 'moved', new.student_id, old.student_id, null);
    end if;
  end if;
  return null;
end;
$$;

-- The student with this roll number, if the caller may manage them (else all fields null).
create function public.card_student_by_roll(p_caller public.staff, p_roll text) returns public.students
language sql stable security definer set search_path = '' as $$
  select s.* from public.students s
   where upper(s.student_code) = upper(trim(coalesce(p_roll, '')))
     and s.deleted_at is null
     and (p_caller.role = 'super_user' or s.zone_id = p_caller.id);
$$;
revoke execute on function public.card_student_by_roll(public.staff, text) from public, anon, authenticated;

-- Block: p_reason 'lost' or 'damaged'.
create function public.block_card(p_roll_number text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller  public.staff := public.card_caller();
  v_student public.students;
  v_card    public.student_cards;
  v_call    uuid;
begin
  if v_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can block cards.');
  end if;
  if p_reason is null or p_reason not in ('lost', 'damaged') then
    return public.card_fail('invalid_reason', 'The reason must be lost or damaged.');
  end if;
  v_student := public.card_student_by_roll(v_caller, p_roll_number);
  if v_student.id is null then
    return public.card_fail('student_not_found', 'No student with this roll number in your campus.');
  end if;

  select * into v_card from public.student_cards
   where student_id = v_student.id and status = 'active' for update;
  if v_card.id is null then
    if exists (select 1 from public.student_cards where student_id = v_student.id and status = 'blocked') then
      return public.card_fail('already_blocked', format('%s''s card is already blocked.', v_student.full_name));
    end if;
    return public.card_fail('no_card', format('%s has no card.', v_student.full_name));
  end if;

  update public.student_cards
     set status = 'blocked', blocked_at = now(), blocked_reason = p_reason, updated_at = now()
   where id = v_card.id;

  -- Whoever has the card now is stopped at once: calls end, kiosk sessions end.
  for v_call in select id from public.calls
                 where student_id = v_student.id and status in ('ringing', 'connected') loop
    perform public.end_call(v_call, 'hung_up');
  end loop;
  update public.kiosk_sessions set ended_at = now(), end_reason = 'blocked'
   where student_id = v_student.id and ended_at is null;

  return jsonb_build_object('ok', true, 'card_uid', v_card.card_uid, 'reason', p_reason)
         || public.card_student_json(v_student);
end;
$$;
revoke execute on function public.block_card(text, text) from public, anon;
grant execute on function public.block_card(text, text) to authenticated;

-- Unblock: super users only. The student's latest blocked card works again.
create function public.unblock_card(p_roll_number text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller  public.staff := public.card_caller();
  v_student public.students;
  v_card    public.student_cards;
begin
  if v_caller.id is null or v_caller.role <> 'super_user' then
    return public.card_fail('not_allowed', 'Only super users can unblock cards.');
  end if;
  v_student := public.card_student_by_roll(v_caller, p_roll_number);
  if v_student.id is null then
    return public.card_fail('student_not_found', 'No student with this roll number.');
  end if;
  if exists (select 1 from public.student_cards where student_id = v_student.id and status = 'active') then
    return public.card_fail('has_active_card', format('%s''s card is not blocked.', v_student.full_name));
  end if;
  select * into v_card from public.student_cards
   where student_id = v_student.id and status = 'blocked'
   order by blocked_at desc limit 1
   for update;
  if v_card.id is null then
    return public.card_fail('no_card', format('%s has no card.', v_student.full_name));
  end if;

  update public.student_cards
     set status = 'active', blocked_at = null, blocked_reason = null, updated_at = now()
   where id = v_card.id;

  return jsonb_build_object('ok', true, 'card_uid', v_card.card_uid) || public.card_student_json(v_student);
end;
$$;
revoke execute on function public.unblock_card(text) from public, anon;
grant execute on function public.unblock_card(text) to authenticated;


-- 4. A roll number can't be changed (the name can) ---------------------------------------
--    Same as 20261201142558_campus_wording.sql, but a different ID is refused.
CREATE OR REPLACE FUNCTION public.update_student(p_student_id uuid, p_student_code text, p_full_name text)
 RETURNS students
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_code text := upper(trim(coalesce(p_student_code, '')));
  v_row  public.students;
begin
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
  end if;
  select * into v_row from public.students where id = p_student_id and deleted_at is null;
  if not found then
    raise exception 'Student not found';
  end if;
  if v_code <> upper(v_row.student_code) then
    raise exception 'A student''s roll number can''t be changed.';
  end if;
  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'Student name is required';
  end if;

  update public.students
     set full_name = trim(p_full_name)
   where id = p_student_id and deleted_at is null
  returning * into v_row;
  return v_row;
end;
$function$;

-- Students are only added with a card now.
revoke execute on function public.create_student(text, text, uuid) from public, anon, authenticated;


-- 5. Student CSV import switched off -------------------------------------------------------
create or replace function public.student_import_row() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.created_at    := now();
  new.import_status := 'error';
  new.import_error  := 'Student import is switched off: students are added with their card in the Campus app.';
  return new;
end;
$$;


-- 6. Old card functions: apps installed today still call these names. They now only ask
--    for the app update; nothing they used to do (typed IDs, moves, replacements, token
--    resets) can happen any more.
create or replace function public.create_student_with_card(p_student_code text, p_full_name text, p_uid text, p_parents jsonb,
                                                           p_zone_id uuid default null, p_move boolean default false,
                                                           p_recharge integer default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.card_fail('app_update_needed', 'This app needs an update. Please close it fully and open it again.');
$$;

create or replace function public.assign_card(p_student_id uuid, p_uid text, p_parents jsonb default null,
                                              p_move boolean default false, p_recharge integer default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.card_fail('app_update_needed', 'This app needs an update. Please close it fully and open it again.');
$$;

create or replace function public.replace_card(p_student_id uuid, p_new_uid text, p_reason text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.card_fail('app_update_needed', 'This app needs an update. Please close it fully and open it again.');
$$;

create or replace function public.preview_card_change(p_student_id uuid, p_uid text, p_action text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.card_fail('app_update_needed', 'This app needs an update. Please close it fully and open it again.');
$$;
