-- Student cards (owner, 2026-12-02, branch feature/nfc-cards)
--
-- Every student gets an RFID card (13.56 MHz MIFARE Classic 1K). We store only the
-- card's serial number (UID) as capital hex, e.g. F1929821 (4 bytes) or 04A1B2C3D4E5F6 (7 bytes).
-- The card is used for recharging; kiosk login stays "type your student ID".
--
-- Card rules:
--   * one card belongs to at most one student; a student has at most one active card
--   * giving a FREE card to a student with no card: tokens stay as they are
--   * moving a card from student A to student B: A's AND B's tokens become 0, A has no card after
--   * replacing a lost or damaged card: the old card is blocked for ever, the student's tokens become 0
--   * a blocked card can never be used again
--   * no resets while the student is on a call
--   * a card is freed (student_id null) only when its student is deleted
-- Every reset is written to card_token_resets (who, how many tokens, which cards, which operator).
--
-- ADDITIVE ONLY: this file creates new tables, functions, triggers, indexes and policies.
-- It changes no existing table, column, policy, function or row. (The companion migration
-- 20261202094443_student_cards_token_log.sql hooks the resets into the existing balance log.)
--
-- The app-facing functions return JSON instead of raising errors, so the app can show
-- details (e.g. who owns a card). Shape:
--   success: {"ok": true, ...}
--   problem: {"ok": false, "error": "<code>", "message": "<plain English>", ...details}
-- Error codes: not_allowed, invalid_card, invalid_action, invalid_reason, student_not_found,
--   student_has_card, student_has_no_card, same_card, card_blocked, card_in_use, other_zone,
--   student_on_call, student_exists, student_exists_without_card, parents_required,
--   invalid_parents, parents_already_set, not_saved.


-- =====================================================================
-- 1. Tables
-- =====================================================================

create table public.student_cards (
  id              uuid primary key default gen_random_uuid(),
  card_uid        text not null unique check (card_uid ~ '^[0-9A-F]{8}([0-9A-F]{6})?$'),
  student_id      uuid references public.students (id),          -- null = free card
  zone_id         uuid references public.staff (id),             -- the student's zone (kept when freed)
  status          text not null default 'active' check (status in ('active', 'blocked')),
  assigned_by     uuid references public.staff (id) on delete set null,
  assigned_at     timestamptz,
  blocked_at      timestamptz,
  blocked_reason  text check (blocked_reason in ('lost', 'damaged')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((status = 'blocked') = (blocked_at is not null))
);
-- A student has at most one active card.
create unique index student_cards_one_active_per_student
  on public.student_cards (student_id) where status = 'active' and student_id is not null;
create index student_cards_student on public.student_cards (student_id);
create index student_cards_zone on public.student_cards (zone_id);

-- One row per student whose tokens were reset by a card change. Never changed or deleted.
create table public.card_token_resets (
  id                  bigint generated always as identity primary key,
  student_id          uuid not null references public.students (id),
  student_code        text not null,
  student_name        text not null,
  zone_id             uuid references public.staff (id),
  reason              text not null check (reason in ('card_moved', 'card_replaced')),
  tokens_removed      numeric(10,1) not null check (tokens_removed >= 0),
  card_uid            text not null,   -- moved: the card that moved; replaced: the NEW card
  old_card_uid        text,            -- replaced: the card that was blocked
  other_student_code  text,            -- moved: the other student in the move
  staff_id            uuid references public.staff (id) on delete set null,
  staff_name          text not null,
  created_at          timestamptz not null default now()
);
create index card_token_resets_student on public.card_token_resets (student_id, created_at desc);
create index card_token_resets_zone on public.card_token_resets (zone_id, created_at desc);
create index card_token_resets_created on public.card_token_resets (created_at desc);

-- Same "log rows never change" guard as balance_changes (reuses its function).
create trigger card_token_resets_frozen
  before update or delete on public.card_token_resets
  for each row execute function public.balance_changes_frozen();


-- =====================================================================
-- 2. Who can read what (no app writes at all: only the functions below)
-- =====================================================================
alter table public.student_cards     enable row level security;
alter table public.card_token_resets enable row level security;
revoke all on public.student_cards, public.card_token_resets from anon;
revoke insert, update, delete, truncate on public.student_cards, public.card_token_resets from authenticated;

create policy "student cards read" on public.student_cards for select to authenticated
  using (public.is_super_user() or zone_id = public.my_zone_id());

create policy "card token resets read" on public.card_token_resets for select to authenticated
  using (public.is_super_user() or zone_id = public.my_zone_id());


-- =====================================================================
-- 3. Small helpers (not callable from the apps)
-- =====================================================================

-- "f1:92:98 21" → "F1929821"
create function public.normalize_card_uid(p_uid text) returns text
language sql immutable set search_path = '' as $$
  select upper(regexp_replace(coalesce(p_uid, ''), '[[:space:]:]', '', 'g'));
$$;

create function public.card_fail(p_code text, p_message text, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('ok', false, 'error', p_code, 'message', p_message) || coalesce(p_extra, '{}'::jsonb);
$$;

-- The caller's staff row if they are an active zone or super user (else all fields null).
create function public.card_caller() returns public.staff
language sql stable security definer set search_path = '' as $$
  select * from public.staff
   where id = auth.uid() and is_active and deleted_at is null and role in ('operator', 'super_user');
$$;

-- Is this student in a call right now (ringing or connected)? Same test as kiosk_student_login.
create function public.student_on_call(p_student_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.calls
                  where student_id = p_student_id and status in ('ringing', 'connected'));
$$;

create function public.card_student_json(p_student public.students) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('student_id', p_student.id, 'student_code', p_student.student_code,
                            'name', p_student.full_name, 'balance', trim_scale(p_student.balance));
$$;

-- Turns an error raised inside a card function into the JSON shape.
create function public.card_error_from(p_message text) returns jsonb
language sql immutable set search_path = '' as $$
  select case
    when p_message like 'student_on_call:%'
      then public.card_fail('student_on_call', trim(substr(p_message, 17)))
    else public.card_fail('not_saved', p_message)
  end;
$$;

-- Parent contacts sent with a card: a JSON list of 1 to 3 {"name": "...", "phone": "..."}.
-- Same checks as set_student_contact. Returns an error (JSON) or null if they're fine.
create function public.card_parents_check(p_parents jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_item  jsonb;
  v_phone text;
  v_seen  text[] := '{}';
begin
  if p_parents is null or jsonb_typeof(p_parents) <> 'array' or jsonb_array_length(p_parents) = 0 then
    return public.card_fail('parents_required', 'Please add at least one parent contact (up to 3).');
  end if;
  if jsonb_array_length(p_parents) > 3 then
    return public.card_fail('invalid_parents', 'Add up to 3 parent contacts here. More can be added later on the student''s page.');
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

-- Saves checked parent contacts in slots 1, 2, 3 (only used for a student with no contacts).
-- Free: a student who is just getting their card has no tokens to pay the contact fee with.
create function public.card_save_parents(p_student_id uuid, p_parents jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.student_contacts (student_id, slot, contact_name, phone)
  select p_student_id, e.n::smallint, trim(e.v->>'name'), public.normalize_phone(e.v->>'phone')
    from jsonb_array_elements(p_parents) with ordinality as e(v, n);
$$;

-- The two functions that set a balance to 0. Their names are what the balance log
-- (log_balance_change) looks for, so each reset is recorded with its reason.
create function public.card_reset_moved(p_student_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.students set balance = 0 where id = p_student_id;
end;
$$;

create function public.card_reset_replaced(p_student_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.students set balance = 0 where id = p_student_id;
end;
$$;

-- Resets one student's tokens to 0 and writes the card_token_resets row.
-- Refuses (raises 'student_on_call: …') if the student is on a call.
create function public.card_reset_tokens(
  p_caller public.staff, p_student_id uuid, p_reason text,
  p_card_uid text, p_old_card_uid text, p_other_student_code text)
returns numeric
language plpgsql security definer set search_path = '' as $$
declare
  v public.students;
begin
  select * into v from public.students where id = p_student_id and deleted_at is null for update;
  if v.id is null then
    raise exception 'Student not found';
  end if;
  if public.student_on_call(v.id) then
    raise exception 'student_on_call: % (%) is on a call right now. Please try again after the call.',
      v.full_name, v.student_code;
  end if;

  if p_reason = 'card_moved' then
    perform public.card_reset_moved(v.id);
  elsif p_reason = 'card_replaced' then
    perform public.card_reset_replaced(v.id);
  else
    raise exception 'Unknown reset reason %', p_reason;
  end if;

  insert into public.card_token_resets
    (student_id, student_code, student_name, zone_id, reason, tokens_removed,
     card_uid, old_card_uid, other_student_code, staff_id, staff_name)
  values (v.id, v.student_code, v.full_name, v.zone_id, p_reason, v.balance,
          p_card_uid, p_old_card_uid, p_other_student_code, p_caller.id, p_caller.full_name);
  return v.balance;
end;
$$;

-- Links a card (new or free or moving) to a student. A blocked card is never linked.
create function public.card_link(p_caller public.staff, p_card_uid text, p_student_id uuid)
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
  returning * into v_row;
  if v_row.id is null then
    raise exception 'This card was reported lost or damaged and can''t be used again. Please use a new card.';
  end if;
  return v_row;
end;
$$;

-- What a card change would do, without changing anything. Used by preview_card_change
-- and by the functions that make the change, so both always agree.
--   p_action 'give'    → card goes to p_student_id (or to a new student when p_student_id is null)
--   p_action 'replace' → p_uid is the NEW card for p_student_id
create function public.card_change_plan(p_caller public.staff, p_student_id uuid, p_uid text, p_action text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid     text := public.normalize_card_uid(p_uid);
  v_student public.students;
  v_card    public.student_cards;
  v_current public.student_cards;   -- the student's active card
  v_owner   public.students;        -- who has the tapped card now
begin
  if p_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can manage cards.');
  end if;
  if p_action is null or p_action not in ('give', 'replace') then
    return public.card_fail('invalid_action', 'The action must be give or replace.');
  end if;
  if v_uid !~ '^[0-9A-F]{8}([0-9A-F]{6})?$' then
    return public.card_fail('invalid_card', 'This card number can''t be read. Please tap the card again.');
  end if;

  if p_student_id is not null then
    select * into v_student from public.students where id = p_student_id and deleted_at is null;
    if v_student.id is null
       or (p_caller.role <> 'super_user' and v_student.zone_id is distinct from p_caller.id) then
      return public.card_fail('student_not_found', 'Student not found in your campus.');
    end if;
    select * into v_current from public.student_cards
     where student_id = v_student.id and status = 'active';
  elsif p_action = 'replace' then
    return public.card_fail('student_not_found', 'Choose the student whose card is being replaced.');
  end if;

  if p_action = 'give' and v_current.id is not null then
    return public.card_fail('student_has_card',
      'This student already has a card. Use Replace card if it was lost or damaged.',
      jsonb_build_object('current_card_uid', v_current.card_uid));
  end if;
  if p_action = 'replace' and v_current.id is null then
    return public.card_fail('student_has_no_card', 'This student has no card yet. Give them a card instead.');
  end if;

  select * into v_card from public.student_cards where card_uid = v_uid;
  if v_card.status = 'blocked' then
    return public.card_fail('card_blocked',
      'This card was reported lost or damaged and can''t be used again. Please use a new card.');
  end if;
  if v_card.id is not null and v_card.id = v_current.id then
    return public.card_fail('same_card', 'This is the student''s current card. Please tap the NEW card.');
  end if;

  if v_card.student_id is not null then
    select * into v_owner from public.students where id = v_card.student_id;
    if p_caller.role <> 'super_user' and v_owner.zone_id is distinct from p_caller.id then
      return public.card_fail('other_zone', 'This card belongs to a student in another campus.');
    end if;
    if p_action = 'replace' then
      return public.card_fail('card_in_use',
        format('This card already belongs to %s (%s). Please use a new card.', v_owner.full_name, v_owner.student_code),
        public.card_student_json(v_owner));
    end if;
    if public.student_on_call(v_owner.id) then
      return public.card_fail('student_on_call',
        format('%s (%s) is on a call right now. Please try again after the call.', v_owner.full_name, v_owner.student_code),
        public.card_student_json(v_owner));
    end if;
  end if;

  -- The student whose tokens would be reset must not be on a call either.
  if v_student.id is not null and (p_action = 'replace' or v_owner.id is not null)
     and public.student_on_call(v_student.id) then
    return public.card_fail('student_on_call',
      format('%s (%s) is on a call right now. Please try again after the call.', v_student.full_name, v_student.student_code),
      public.card_student_json(v_student));
  end if;

  if p_action = 'replace' then
    return jsonb_build_object(
      'ok', true, 'action', 'replace', 'card_uid', v_uid, 'old_card_uid', v_current.card_uid,
      'needs_move', false,
      'resets', jsonb_build_array(public.card_student_json(v_student)
                                  || jsonb_build_object('reason', 'card_replaced', 'tokens_removed', trim_scale(v_student.balance))));
  end if;

  if v_owner.id is null then
    -- A free (or brand-new) card: no reset.
    return jsonb_build_object('ok', true, 'action', 'give', 'card_uid', v_uid, 'needs_move', false,
                              'resets', '[]'::jsonb);
  end if;

  -- The card belongs to another student: giving it means MOVING it. Both reset to 0.
  return jsonb_build_object(
    'ok', true, 'action', 'give', 'card_uid', v_uid, 'needs_move', true,
    'from', public.card_student_json(v_owner),
    'resets', jsonb_build_array(public.card_student_json(v_owner)
                                || jsonb_build_object('reason', 'card_moved', 'loses_card', true,
                                                      'tokens_removed', trim_scale(v_owner.balance)))
              || case when v_student.id is null then '[]'::jsonb
                      else jsonb_build_array(public.card_student_json(v_student)
                                             || jsonb_build_object('reason', 'card_moved', 'loses_card', false,
                                                                   'tokens_removed', trim_scale(v_student.balance)))
                 end);
end;
$$;


-- =====================================================================
-- 4. Functions the apps call
-- =====================================================================

-- 4.1 What is this card?  status: unassigned | assigned | blocked | other_zone
-- Student details (id, student_code, name, balance) only for the caller's own zone
-- (super users: any zone). Never another zone's details.
create function public.lookup_card(p_uid text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_caller public.staff := public.card_caller();
  v_uid    text := public.normalize_card_uid(p_uid);
  v_card   public.student_cards;
  v_s      public.students;
  v_mine   boolean;
begin
  if v_caller.id is null then
    return public.card_fail('not_allowed', 'Only campus teams and super users can look up cards.');
  end if;
  if v_uid !~ '^[0-9A-F]{8}([0-9A-F]{6})?$' then
    return public.card_fail('invalid_card', 'This card number can''t be read. Please tap the card again.');
  end if;

  select * into v_card from public.student_cards where card_uid = v_uid;
  if v_card.student_id is not null then
    select * into v_s from public.students where id = v_card.student_id and deleted_at is null;
  end if;
  v_mine := v_s.id is not null and (v_caller.role = 'super_user' or v_s.zone_id = v_caller.id);

  if v_card.status = 'blocked' then
    return jsonb_build_object('ok', true, 'status', 'blocked', 'card_uid', v_uid,
                              'blocked_reason', v_card.blocked_reason)
           || case when v_mine then public.card_student_json(v_s) else '{}'::jsonb end;
  end if;
  if v_s.id is null then
    return jsonb_build_object('ok', true, 'status', 'unassigned', 'card_uid', v_uid);
  end if;
  if not v_mine then
    return jsonb_build_object('ok', true, 'status', 'other_zone', 'card_uid', v_uid);
  end if;
  return jsonb_build_object('ok', true, 'status', 'assigned', 'card_uid', v_uid) || public.card_student_json(v_s);
end;
$$;

-- 4.2 What WOULD happen (who loses the card, whose tokens become 0)? Changes nothing.
-- p_student_id null + 'give' = for a new student (Add student).
create function public.preview_card_change(p_student_id uuid, p_uid text, p_action text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.card_change_plan(public.card_caller(), p_student_id, p_uid, p_action);
$$;

-- 4.3 Add student + parents + card, all or nothing.
-- Uses create_student() for the student checks (ID format, name, campus, ID not used).
-- p_zone_id: super users choose the campus; zones always add to their own campus.
create function public.create_student_with_card(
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
    perform public.card_link(v_caller, v_plan->>'card_uid', v_student.id);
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

-- 4.4 Give a card to an existing student who has no active card.
-- A student with no parent contacts must get them now (p_parents, 1 to 3).
create function public.assign_card(p_student_id uuid, p_uid text, p_parents jsonb default null, p_move boolean default false)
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
    perform public.card_link(v_caller, v_plan->>'card_uid', p_student_id);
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

-- 4.5 Replace a lost or damaged card: old card blocked for ever, new (free) card linked,
-- the student's tokens become 0. Returns the tokens removed.
create function public.replace_card(p_student_id uuid, p_new_uid text, p_reason text)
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
    perform public.card_link(v_caller, v_plan->>'card_uid', p_student_id);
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


-- =====================================================================
-- 5. Cards follow their student (new trigger on students; the table itself is unchanged)
--    * student deleted → their active card is freed for reuse (a blocked card stays blocked)
--    * student moved to another zone (Super app) → their cards move zone too
-- =====================================================================
create function public.student_cards_follow_student() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    update public.student_cards
       set student_id = null, updated_at = now()
     where student_id = new.id and status = 'active';
  end if;
  if new.zone_id is distinct from old.zone_id then
    update public.student_cards
       set zone_id = new.zone_id, updated_at = now()
     where student_id = new.id;
  end if;
  return null;
end;
$$;

create trigger students_cards_follow
  after update of deleted_at, zone_id on public.students
  for each row execute function public.student_cards_follow_student();


-- =====================================================================
-- 6. Student import (students only: no parents, no card)
--    Super users add rows (Supabase dashboard CSV import, see docs/student-import.md).
--    A trigger checks each row, adds the student and fills in import_status / import_error.
--    A bad row never stops the others.
-- =====================================================================
create table public.student_import (
  id             bigint generated always as identity primary key,
  zone           text,          -- the Campus ID, e.g. ZONE-01
  student_id     text,          -- the student ID printed on the ID card
  name           text,
  import_status  text check (import_status in ('added', 'error')),
  import_error   text,
  created_at     timestamptz not null default now()
);
create index student_import_created on public.student_import (created_at desc);

alter table public.student_import enable row level security;
revoke all on public.student_import from anon;
revoke update, delete, truncate on public.student_import from authenticated;
create policy "student import read" on public.student_import for select to authenticated
  using (public.is_super_user());
create policy "student import add" on public.student_import for insert to authenticated
  with check (public.is_super_user());

create function public.student_import_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_zone uuid;
begin
  new.zone          := public.clean_zone_id(new.zone);
  new.student_id    := upper(trim(coalesce(new.student_id, '')));
  new.name          := trim(coalesce(new.name, ''));
  new.created_at    := now();   -- rows of one upload share this time
  new.import_status := 'error';
  new.import_error  := null;

  -- Logged-in app users must be super users (the dashboard runs without a login).
  if auth.uid() is not null and not public.is_super_user() then
    new.import_error := 'Only super users can import students';
    return new;
  end if;

  select id into v_zone from public.staff
   where login_id = new.zone and role = 'operator' and deleted_at is null;
  if v_zone is null then
    new.import_error := format('Campus ID "%s" not found', new.zone);
    return new;
  end if;
  if new.name = '' then
    new.import_error := 'Name is missing';
    return new;
  end if;
  if new.student_id !~ '^[A-Z0-9-]{3,20}$' then
    new.import_error := 'Student ID must be 3–20 letters, numbers or dashes';
    return new;
  end if;
  if exists (select 1 from public.student_import
              where student_id = new.student_id and created_at = new.created_at) then
    new.import_error := format('Student ID %s is in this file more than once', new.student_id);
    return new;
  end if;
  -- Student IDs are unique across ALL campuses (owner's choice, 2026-11-28).
  if exists (select 1 from public.students
              where upper(student_code) = new.student_id and deleted_at is null) then
    new.import_error := format('Student ID %s is already used (it may be in another campus)', new.student_id);
    return new;
  end if;

  begin
    insert into public.students (student_code, full_name, zone_id)
    values (new.student_id, new.name, v_zone);
  exception when others then
    new.import_error := 'Could not add: ' || sqlerrm;
    return new;
  end;

  new.import_status := 'added';
  return new;
end;
$$;

create trigger student_import_row
  before insert on public.student_import
  for each row execute function public.student_import_row();


-- =====================================================================
-- 7. Who may call which function
-- =====================================================================
revoke execute on function public.lookup_card(text) from public, anon;
revoke execute on function public.preview_card_change(uuid, text, text) from public, anon;
revoke execute on function public.create_student_with_card(text, text, text, jsonb, uuid, boolean) from public, anon;
revoke execute on function public.assign_card(uuid, text, jsonb, boolean) from public, anon;
revoke execute on function public.replace_card(uuid, text, text) from public, anon;
grant execute on function public.lookup_card(text) to authenticated;
grant execute on function public.preview_card_change(uuid, text, text) to authenticated;
grant execute on function public.create_student_with_card(text, text, text, jsonb, uuid, boolean) to authenticated;
grant execute on function public.assign_card(uuid, text, jsonb, boolean) to authenticated;
grant execute on function public.replace_card(uuid, text, text) to authenticated;

-- Internal only (the reset functions above all: no app may call them directly).
revoke execute on function public.normalize_card_uid(text) from public, anon, authenticated;
revoke execute on function public.card_fail(text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.card_caller() from public, anon, authenticated;
revoke execute on function public.student_on_call(uuid) from public, anon, authenticated;
revoke execute on function public.card_student_json(public.students) from public, anon, authenticated;
revoke execute on function public.card_error_from(text) from public, anon, authenticated;
revoke execute on function public.card_parents_check(jsonb) from public, anon, authenticated;
revoke execute on function public.card_save_parents(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.card_reset_moved(uuid) from public, anon, authenticated;
revoke execute on function public.card_reset_replaced(uuid) from public, anon, authenticated;
revoke execute on function public.card_reset_tokens(public.staff, uuid, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.card_link(public.staff, text, uuid) from public, anon, authenticated;
revoke execute on function public.card_change_plan(public.staff, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.student_cards_follow_student() from public, anon, authenticated;
revoke execute on function public.student_import_row() from public, anon, authenticated;
