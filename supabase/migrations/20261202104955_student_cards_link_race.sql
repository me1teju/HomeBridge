-- Student cards: fix a race when two phones give the SAME new card at the same moment
-- (owner's check list, case 7, 2026-12-02, branch feature/nfc-cards).
--
-- The problem: both phones check the card first ("free": it isn't in student_cards yet),
-- then both save. The second save's "insert … on conflict do update" found the row the first
-- phone had just added and quietly moved the card to the second student, with no token
-- reset and no error.
-- The fix: a card is linked only if its owner is still the one the check saw (nobody, or the
-- student it is being moved from). Otherwise the save stops with 'card_in_use', and the
-- second phone asks for the card again.
--
-- Changes only functions added by 20261202094442_student_cards.sql (this feature):
--   + card_link_checked()                 new: card_link() with the owner check
--   ~ card_error_from()                   also turns 'card_in_use:' / 'card_blocked:' into codes
--   ~ create_student_with_card(), assign_card(), replace_card()
--                                         same as before, but call card_link_checked()
-- card_link() stays (no longer used). No table changes, no data changes.

create function public.card_link_checked(
  p_caller public.staff, p_card_uid text, p_student_id uuid, p_expected_owner uuid)
returns public.student_cards
language plpgsql security definer set search_path = '' as $$
declare
  v_zone uuid;
  v_row  public.student_cards;
begin
  select zone_id into v_zone from public.students where id = p_student_id;
  insert into public.student_cards (card_uid, student_id, zone_id, status, assigned_by, assigned_at)
  values (p_card_uid, p_student_id, v_zone, 'active', p_caller.id, now())
  on conflict (card_uid) do update
     set student_id = excluded.student_id, zone_id = excluded.zone_id,
         assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at, updated_at = now()
   where public.student_cards.status = 'active'
     and public.student_cards.student_id is not distinct from p_expected_owner
  returning * into v_row;
  if v_row.id is null then
    if exists (select 1 from public.student_cards where card_uid = p_card_uid and status = 'blocked') then
      raise exception 'card_blocked: This card was reported lost or damaged and can''t be used again. Please use a new card.';
    end if;
    raise exception 'card_in_use: This card was just given to another student on another phone. Please tap it again.';
  end if;
  return v_row;
end;
$$;
revoke execute on function public.card_link_checked(public.staff, text, uuid, uuid) from public, anon, authenticated;

create or replace function public.card_error_from(p_message text) returns jsonb
language sql immutable set search_path = '' as $$
  select case
    when p_message like 'student_on_call:%'
      then public.card_fail('student_on_call', trim(substr(p_message, 17)))
    when p_message like 'card_in_use:%'
      then public.card_fail('card_in_use', trim(substr(p_message, 13)))
    when p_message like 'card_blocked:%'
      then public.card_fail('card_blocked', trim(substr(p_message, 14)))
    else public.card_fail('not_saved', p_message)
  end;
$$;

-- The three save functions, unchanged except for the card_link_checked() call
-- (expected owner = the student the card moves from, or nobody).
create or replace function public.create_student_with_card(
  p_student_code text, p_full_name text, p_uid text, p_parents jsonb,
  p_zone_id uuid default null, p_move boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller   public.staff := public.card_caller();
  v_code     text := upper(trim(coalesce(p_student_code, '')));
  v_existing public.students;
  v_plan     jsonb;
  v_err      jsonb;
  v_student  public.students;
  v_removed  numeric := 0;
begin
  if v_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can add students.');
  end if;

  -- Student ID already used?
  select * into v_existing from public.students
   where upper(student_code) = v_code and deleted_at is null;
  if v_existing.id is not null then
    if (v_caller.role = 'super_user' or v_existing.zone_id = v_caller.id)
       and not exists (select 1 from public.student_cards
                        where student_id = v_existing.id and status = 'active') then
      return public.card_fail('student_exists_without_card',
        format('Student ID %s is already added but has no card yet. Give this card to them instead?', v_code),
        public.card_student_json(v_existing));
    end if;
    return public.card_fail('student_exists',
      format('Student ID %s is already used (it may be in another campus)', v_code));
  end if;

  v_err := public.card_parents_check(p_parents);
  if v_err is not null then
    return v_err;
  end if;

  -- Lock the card (if we know it) so two phones can't use it at the same moment.
  perform 1 from public.student_cards where card_uid = public.normalize_card_uid(p_uid) for update;
  v_plan := public.card_change_plan(v_caller, null, p_uid, 'give');
  if not (v_plan->>'ok')::boolean then
    return v_plan;
  end if;
  if (v_plan->>'needs_move')::boolean and not coalesce(p_move, false) then
    return public.card_fail('card_in_use',
      format('This card belongs to %s (%s, %s tokens). Move it to the new student? %s''s tokens will become 0.',
             v_plan->'from'->>'name', v_plan->'from'->>'student_code', v_plan->'from'->>'balance', v_plan->'from'->>'name'),
      v_plan->'from');
  end if;

  begin
    v_student := public.create_student(p_student_code, p_full_name, p_zone_id);
    perform public.card_save_parents(v_student.id, p_parents);
    if (v_plan->>'needs_move')::boolean then
      v_removed := public.card_reset_tokens(v_caller, (v_plan->'from'->>'student_id')::uuid, 'card_moved',
                                            v_plan->>'card_uid', null, v_student.student_code);
    end if;
    perform public.card_link_checked(v_caller, v_plan->>'card_uid', v_student.id,
                                    (v_plan->'from'->>'student_id')::uuid);
  exception
    when unique_violation then
      return public.card_fail('not_saved', 'This card or student ID was just used on another phone. Please check and try again.');
    when others then
      return public.card_error_from(sqlerrm);
  end;

  return jsonb_build_object('ok', true, 'card_uid', v_plan->>'card_uid', 'moved_from', v_plan->'from',
                            'tokens_removed', trim_scale(v_removed))
         || public.card_student_json(v_student);
end;
$$;

create or replace function public.assign_card(p_student_id uuid, p_uid text, p_parents jsonb default null, p_move boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller      public.staff := public.card_caller();
  v_plan        jsonb;
  v_err         jsonb;
  v_has_parents boolean;
  v_student     public.students;
  v_from_rm     numeric := 0;
  v_self_rm     numeric := 0;
begin
  if v_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can give cards.');
  end if;

  perform 1 from public.student_cards where card_uid = public.normalize_card_uid(p_uid) for update;
  perform 1 from public.students where id = p_student_id for update;
  v_plan := public.card_change_plan(v_caller, p_student_id, p_uid, 'give');
  if not (v_plan->>'ok')::boolean then
    return v_plan;
  end if;
  select * into v_student from public.students where id = p_student_id;

  v_has_parents := exists (select 1 from public.student_contacts where student_id = p_student_id);
  if not v_has_parents then
    v_err := public.card_parents_check(p_parents);
    if v_err is not null then
      return v_err;
    end if;
  elsif p_parents is not null and jsonb_typeof(p_parents) = 'array' and jsonb_array_length(p_parents) > 0 then
    return public.card_fail('parents_already_set',
      'This student already has parent contacts. Change them on the student''s page.');
  end if;

  if (v_plan->>'needs_move')::boolean and not coalesce(p_move, false) then
    return public.card_fail('card_in_use',
      format('This card belongs to %s (%s, %s tokens). Move it to %s? Both students'' tokens will become 0.',
             v_plan->'from'->>'name', v_plan->'from'->>'student_code', v_plan->'from'->>'balance', v_student.full_name),
      v_plan->'from');
  end if;

  begin
    if not v_has_parents then
      perform public.card_save_parents(p_student_id, p_parents);
    end if;
    if (v_plan->>'needs_move')::boolean then
      v_from_rm := public.card_reset_tokens(v_caller, (v_plan->'from'->>'student_id')::uuid, 'card_moved',
                                            v_plan->>'card_uid', null, v_student.student_code);
      v_self_rm := public.card_reset_tokens(v_caller, p_student_id, 'card_moved',
                                            v_plan->>'card_uid', null, v_plan->'from'->>'student_code');
    end if;
    perform public.card_link_checked(v_caller, v_plan->>'card_uid', p_student_id,
                                    (v_plan->'from'->>'student_id')::uuid);
  exception
    when unique_violation then
      return public.card_fail('not_saved', 'This card was just used on another phone. Please check and try again.');
    when others then
      return public.card_error_from(sqlerrm);
  end;

  return jsonb_build_object('ok', true, 'card_uid', v_plan->>'card_uid', 'student_id', p_student_id,
                            'moved_from', v_plan->'from',
                            'tokens_removed_from_previous_owner', trim_scale(v_from_rm),
                            'tokens_removed', trim_scale(v_self_rm));
end;
$$;

create or replace function public.replace_card(p_student_id uuid, p_new_uid text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_caller  public.staff := public.card_caller();
  v_plan    jsonb;
  v_removed numeric;
begin
  if v_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can replace cards.');
  end if;
  if p_reason is null or p_reason not in ('lost', 'damaged') then
    return public.card_fail('invalid_reason', 'The reason must be lost or damaged.');
  end if;

  perform 1 from public.student_cards where card_uid = public.normalize_card_uid(p_new_uid) for update;
  perform 1 from public.students where id = p_student_id for update;
  v_plan := public.card_change_plan(v_caller, p_student_id, p_new_uid, 'replace');
  if not (v_plan->>'ok')::boolean then
    return v_plan;
  end if;

  begin
    update public.student_cards
       set status = 'blocked', blocked_at = now(), blocked_reason = p_reason, updated_at = now()
     where card_uid = v_plan->>'old_card_uid';
    v_removed := public.card_reset_tokens(v_caller, p_student_id, 'card_replaced',
                                          v_plan->>'card_uid', v_plan->>'old_card_uid', null);
    perform public.card_link_checked(v_caller, v_plan->>'card_uid', p_student_id,
                                    (v_plan->'from'->>'student_id')::uuid);
  exception
    when unique_violation then
      return public.card_fail('not_saved', 'This card was just used on another phone. Please check and try again.');
    when others then
      return public.card_error_from(sqlerrm);
  end;

  return jsonb_build_object('ok', true, 'student_id', p_student_id, 'card_uid', v_plan->>'card_uid',
                            'old_card_uid', v_plan->>'old_card_uid', 'tokens_removed', trim_scale(v_removed));
end;
$$;

