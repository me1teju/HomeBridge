-- Parent contact fee: an on/off switch and an amount, set by super users (owner, 2026-12-07;
-- step 2 of "token settings"). Contacts have been free since 2026-12-02 (20261202132734).
--
-- The switch and amount live in token_settings (contact_fee_on, contact_fee), added in step 1;
-- they start OFF at 50, so nothing changes until a super user switches the fee on.
--
-- Fee ON (owner's rules):
--  * Adding a parent, or changing a parent's number, takes the fee from the student's tokens.
--    Only the name changing is free. Too few tokens → refused ("Please recharge first").
--  * A number typed wrongly can be fixed for free within 5 minutes, and a fee can be undone
--    within 5 minutes (revert_contact_fee, unchanged) — the rules from before 2026-12-02.
--  * The app sends the fee it showed (p_expected_fee). If a super user changed it meanwhile,
--    the server refuses instead of charging a different amount.
--  * "Add student" and "Give card" (a student with no parents yet): parents are entered on the
--    same screen. The student may have too few tokens (a new student has 0), so those screens
--    also take a recharge (50 / 100 / 200, p_recharge) and everything happens in one save:
--    recharge → fees → card. The recharge counts toward the campus's daily recharge limit.
--  * Every fee is a contact_fees row (Insights already count them); the balance log sees it as
--    'contact_fee', because the card screens now save each parent through set_student_contact.
-- Fee OFF: exactly as today (free, logged in contact_changes).

-- ---------------------------------------------------------------------
-- 1. Reading and changing the fee
-- ---------------------------------------------------------------------
-- The fee right now (0 when switched off). Server-only.
create function public.contact_fee_amount() returns integer
language sql stable security definer set search_path = '' as $$
  select case when s.contact_fee_on then s.contact_fee else 0 end from public.token_settings s where s.id;
$$;
revoke execute on function public.contact_fee_amount() from public, anon, authenticated;

-- For the Campus and Super apps: what to show before saving a contact.
create function public.contact_fee_now() returns integer
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Only campus teams and super users can see this';
  end if;
  return public.contact_fee_amount();
end;
$$;
revoke execute on function public.contact_fee_now() from public, anon;
grant execute on function public.contact_fee_now() to authenticated;

-- Super users switch the fee on/off and set the amount (Super app, step 3). Logged.
create function public.super_set_contact_fee(p_on boolean, p_fee integer)
returns public.token_settings
language plpgsql security definer set search_path = '' as $$
declare
  v_me  public.staff;
  v_old public.token_settings;
  v_new public.token_settings;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can change the contact fee';
  end if;
  select * into v_me from public.staff where id = auth.uid();
  if p_on is null or p_fee is null or p_fee < 1 or p_fee > 1000 then
    raise exception 'The contact fee must be a whole number from 1 to 1000 tokens';
  end if;
  select * into v_old from public.token_settings where id for update;
  update public.token_settings
     set contact_fee_on = p_on, contact_fee = p_fee,
         updated_at = now(), updated_by = v_me.id, updated_by_name = v_me.full_name
   where id
  returning * into v_new;
  insert into public.token_setting_changes (setting, old_value, new_value, staff_id, staff_name)
  select x.setting, x.old_value, x.new_value, v_me.id, v_me.full_name
    from (values ('contact_fee_on', v_old.contact_fee_on::text, v_new.contact_fee_on::text),
                 ('contact_fee', v_old.contact_fee::text, v_new.contact_fee::text)) as x(setting, old_value, new_value)
   where x.old_value <> x.new_value;
  return v_new;
end;
$$;
revoke execute on function public.super_set_contact_fee(boolean, integer) from public, anon;
grant execute on function public.super_set_contact_fee(boolean, integer) to authenticated;

-- ---------------------------------------------------------------------
-- 2. set_student_contact: + the fee when switched on (+ p_expected_fee).
--    Old Campus builds call it with 4 arguments: p_expected_fee is then null (no check).
-- ---------------------------------------------------------------------
drop function public.set_student_contact(uuid, smallint, text, text);

create function public.set_student_contact(p_student_id uuid, p_slot smallint, p_contact_name text,
                                           p_phone text, p_expected_fee integer default null)
 RETURNS student_contacts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_phone   text := public.normalize_phone(p_phone);
  v_fee     integer := public.contact_fee_amount();
  v_staff   public.staff;
  v_student public.students;
  v_old     public.student_contacts;
  v_open    public.contact_fees;     -- this slot's paid fee that can still be undone (5 min)
  v_row     public.student_contacts;
begin
  select * into v_staff from public.staff where id = auth.uid() and is_active
                                    and (role <> 'super_user' or public.staff_mfa_ok());
  if not found then
    raise exception 'Only admins can change contacts';
  end if;
  if not public.can_manage_student(p_student_id) then
    raise exception 'Student not found in your campus';
  end if;
  if p_slot not between 1 and 5 then
    raise exception 'Contact slot must be between 1 and 5';
  end if;
  if v_phone !~ '^\+91[0-9]{10}$' then
    raise exception 'Phone number must be a 10-digit Indian mobile number';
  end if;
  if coalesce(trim(p_contact_name), '') = '' then
    raise exception 'Contact name is required';
  end if;
  select * into v_student from public.students
   where id = p_student_id and deleted_at is null
     for update;
  if not found then
    raise exception 'Student not found';
  end if;
  if exists (select 1 from public.student_contacts
             where student_id = p_student_id and phone = v_phone and slot <> p_slot) then
    raise exception 'This phone number is already a contact for this student';
  end if;

  select * into v_old from public.student_contacts where student_id = p_student_id and slot = p_slot;

  if not (found and v_old.phone = v_phone) then
    -- A new number (empty slot or a different number).
    if v_fee > 0 then
      -- Is the current contact one added by a fee that can still be undone? Then this is a
      -- typo fix: free, logged as a correction (amount 0).
      if v_old.phone is not null then
        select f.* into v_open from public.contact_fees f
         where f.student_id = p_student_id and f.slot = p_slot
           and f.corrects_fee_id is null
           and f.created_at > now() - interval '5 minutes'
           and not exists (select 1 from public.contact_fee_reversals r where r.fee_id = f.id)
           and (f.phone = v_old.phone
                or exists (select 1 from public.contact_fees c
                            where c.corrects_fee_id = f.id and c.phone = v_old.phone))
         order by f.created_at desc
         limit 1;
      end if;

      if v_open.id is not null then
        insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                         staff_id, staff_name, amount, new_balance,
                                         corrects_fee_id, previous_contact_name, previous_phone)
        values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
                v_staff.id, v_staff.full_name, 0, v_student.balance,
                v_open.id, v_old.contact_name, v_old.phone);
      else
        if p_expected_fee is not null and p_expected_fee <> v_fee then
          raise exception 'The contact fee is now % tokens. Please check and try again.', v_fee;
        end if;
        if v_student.balance < v_fee then
          raise exception 'Not enough tokens. Please recharge before adding a contact (adding a contact costs % tokens; the balance is %).',
            v_fee, trim_scale(v_student.balance);
        end if;
        update public.students set balance = balance - v_fee
         where id = p_student_id
        returning * into v_student;
        insert into public.contact_fees (student_id, student_code, slot, contact_name, phone,
                                         staff_id, staff_name, amount, new_balance,
                                         previous_contact_name, previous_phone)
        values (p_student_id, v_student.student_code, p_slot, trim(p_contact_name), v_phone,
                v_staff.id, v_staff.full_name, v_fee, v_student.balance,
                v_old.contact_name, v_old.phone);
      end if;
    end if;

    -- Every new or changed number is logged (fee or not).
    insert into public.contact_changes (student_id, student_code, zone_id, slot, action, contact_name, phone,
                                        previous_contact_name, previous_phone, staff_id, staff_name)
    values (p_student_id, v_student.student_code, v_student.zone_id, p_slot,
            case when v_old.phone is null then 'added' else 'changed' end,
            trim(p_contact_name), v_phone, v_old.contact_name, v_old.phone, v_staff.id, v_staff.full_name);
  end if;

  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (p_student_id, p_slot, trim(p_contact_name), v_phone)
  on conflict (student_id, slot)
    do update set contact_name = excluded.contact_name, phone = excluded.phone
  returning * into v_row;
  return v_row;
end;
$function$;
revoke execute on function public.set_student_contact(uuid, smallint, text, text, integer) from public, anon;
grant execute on function public.set_student_contact(uuid, smallint, text, text, integer) to authenticated;

-- ---------------------------------------------------------------------
-- 3. Parents entered with a card: each one through set_student_contact, so the fee, the
--    contact_changes log and the balance log work exactly as on the student page.
-- ---------------------------------------------------------------------
create or replace function public.card_save_parents(p_student_id uuid, p_parents jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_item jsonb;
  v_slot smallint;
begin
  for v_item, v_slot in
    select e.v, e.n::smallint from jsonb_array_elements(p_parents) with ordinality as e(v, n)
  loop
    perform public.set_student_contact(p_student_id, v_slot, v_item->>'name', v_item->>'phone');
  end loop;
end;
$$;
revoke execute on function public.card_save_parents(uuid, jsonb) from public, anon, authenticated;

-- What do these parents cost, and is there enough? null = fine, else the card_fail answer.
-- p_balance = the tokens the student will have before the fees (after any card move, without
-- the recharge). Server-only.
create function public.card_fee_check(p_parents jsonb, p_balance numeric, p_recharge integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_fee   integer := public.contact_fee_amount();
  v_n     integer := coalesce(jsonb_array_length(p_parents), 0);
  v_total integer := v_fee * v_n;
  v_need  numeric;
begin
  if p_recharge is not null and p_recharge not in (50, 100, 200) then
    return public.card_fail('invalid_recharge', 'Recharge amount must be 50, 100 or 200');
  end if;
  if v_total = 0 or p_balance + coalesce(p_recharge, 0) >= v_total then
    return null;
  end if;
  v_need := v_total - p_balance;
  return public.card_fail('recharge_needed',
    format('Adding %s parent%s costs %s tokens (%s each). The student has %s tokens. Recharge at least %s tokens in this step.',
           v_n, case when v_n = 1 then '' else 's' end, v_total, v_fee, trim_scale(p_balance), trim_scale(v_need)),
    jsonb_build_object('fee', v_fee, 'fee_total', v_total, 'balance', p_balance, 'need', v_need));
end;
$$;
revoke execute on function public.card_fee_check(jsonb, numeric, integer) from public, anon, authenticated;

-- A campus recharge in a card screen would go over today's limit: save the "paused" alert for
-- super users (like campus_recharge_by_card) and answer with the refusal. null = fine.
create function public.card_recharge_limit_check(p_caller public.staff, p_amount integer)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_amount is null or p_caller.role <> 'operator'
     or not public.campus_recharge_refused(p_caller.id, p_amount) then
    return null;
  end if;
  insert into public.recharge_limit_alerts
    (zone_id, zone_login_id, zone_name, day, kind, limit_value, total_today, refused_count, last_refused_amount)
  values (p_caller.id, p_caller.login_id, p_caller.full_name, public.india_today(), 'stopped',
          (select stop_at from public.recharge_limits), public.campus_recharged_today(p_caller.id), 1, p_amount)
  on conflict (zone_id, day) where kind = 'stopped' do update
     set refused_count       = public.recharge_limit_alerts.refused_count + 1,
         last_refused_amount = excluded.last_refused_amount,
         total_today         = excluded.total_today,
         limit_value         = excluded.limit_value,
         updated_at          = now();
  return public.card_fail('recharge_limit',
    'Your campus has reached today''s recharge limit. A super user has been told and can allow more. '
    || 'Please don''t take cash for recharges until then.');
end;
$$;
revoke execute on function public.card_recharge_limit_check(public.staff, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Add student with card: + p_recharge. Otherwise as 20261202104955_student_cards_link_race.
-- ---------------------------------------------------------------------
drop function public.create_student_with_card(text, text, text, jsonb, uuid, boolean);

create function public.create_student_with_card(p_student_code text, p_full_name text, p_uid text, p_parents jsonb,
                                                p_zone_id uuid default null, p_move boolean default false,
                                                p_recharge integer default null)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- New: the parents' fees (a new student has 0 tokens, so the recharge must cover them).
  v_err := public.card_fee_check(p_parents, 0, p_recharge);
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

  -- New: the campus's daily recharge limit (the alert must be saved, so this is answered, not raised).
  v_err := public.card_recharge_limit_check(v_caller, p_recharge);
  if v_err is not null then
    return v_err;
  end if;

  begin
    v_student := public.create_student(p_student_code, p_full_name, p_zone_id);
    if p_recharge is not null then
      perform public.recharge_student(v_student.student_code, p_recharge);   -- new
    end if;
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

  select * into v_student from public.students where id = v_student.id;
  return jsonb_build_object('ok', true, 'card_uid', v_plan->>'card_uid', 'moved_from', v_plan->'from',
                            'tokens_removed', trim_scale(v_removed),
                            'recharged', coalesce(p_recharge, 0),
                            'fees', public.contact_fee_amount() * jsonb_array_length(p_parents))
         || public.card_student_json(v_student);
end;
$function$;
revoke execute on function public.create_student_with_card(text, text, text, jsonb, uuid, boolean, integer) from public, anon;
grant execute on function public.create_student_with_card(text, text, text, jsonb, uuid, boolean, integer) to authenticated;

-- ---------------------------------------------------------------------
-- 5. Give card (student without a card): + p_recharge. A card move now resets the tokens
--    BEFORE the recharge and the fees (otherwise the reset would wipe the new recharge).
--    Otherwise as before.
-- ---------------------------------------------------------------------
drop function public.assign_card(uuid, text, jsonb, boolean);

create function public.assign_card(p_student_id uuid, p_uid text, p_parents jsonb default null,
                                   p_move boolean default false, p_recharge integer default null)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- New: the parents' fees. After a card move this student's tokens become 0 first.
    v_err := public.card_fee_check(p_parents,
               case when (v_plan->>'needs_move')::boolean then 0 else v_student.balance end, p_recharge);
    if v_err is not null then
      return v_err;
    end if;
  elsif p_parents is not null and jsonb_typeof(p_parents) = 'array' and jsonb_array_length(p_parents) > 0 then
    return public.card_fail('parents_already_set',
      'This student already has parent contacts. Change them on the student''s page.');
  elsif p_recharge is not null and p_recharge not in (50, 100, 200) then
    return public.card_fail('invalid_recharge', 'Recharge amount must be 50, 100 or 200');
  end if;

  if (v_plan->>'needs_move')::boolean and not coalesce(p_move, false) then
    return public.card_fail('card_in_use',
      format('This card belongs to %s (%s, %s tokens). Move it to %s? Both students'' tokens will become 0.',
             v_plan->'from'->>'name', v_plan->'from'->>'student_code', v_plan->'from'->>'balance', v_student.full_name),
      v_plan->'from');
  end if;

  -- New: the campus's daily recharge limit (answered, so the alert is kept).
  v_err := public.card_recharge_limit_check(v_caller, p_recharge);
  if v_err is not null then
    return v_err;
  end if;

  begin
    if (v_plan->>'needs_move')::boolean then
      v_from_rm := public.card_reset_tokens(v_caller, (v_plan->'from'->>'student_id')::uuid, 'card_moved',
                                            v_plan->>'card_uid', null, v_student.student_code);
      v_self_rm := public.card_reset_tokens(v_caller, p_student_id, 'card_moved',
                                            v_plan->>'card_uid', null, v_plan->'from'->>'student_code');
    end if;
    if p_recharge is not null then
      perform public.recharge_student(v_student.student_code, p_recharge);   -- new
    end if;
    if not v_has_parents then
      perform public.card_save_parents(p_student_id, p_parents);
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
                            'tokens_removed', trim_scale(v_self_rm),
                            'recharged', coalesce(p_recharge, 0),
                            'fees', case when v_has_parents then 0
                                         else public.contact_fee_amount() * jsonb_array_length(p_parents) end);
end;
$function$;
revoke execute on function public.assign_card(uuid, text, jsonb, boolean, integer) from public, anon;
grant execute on function public.assign_card(uuid, text, jsonb, boolean, integer) to authenticated;
