-- Parent contact fee switch (migration 20261207110408, owner 2026-12-07).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/contact-fee.sql
-- Needs: one active super user. Makes its own throwaway campus, students and cards.
do $$
declare
  r       text := '';
  v_za    uuid := gen_random_uuid();
  v_super uuid;
  s1      uuid;
  s2      uuid;
  s3      uuid;
  sx      uuid;
  v_fee   bigint;
  v_res   jsonb;
  v_n     numeric;
  v_m     numeric;
  v_msg   text;
  za      text;
  su      text;
  par1    jsonb := '[{"name": "Fee Dad", "phone": "9000000401"}]';
  par2    jsonb := '[{"name": "Fee Dad", "phone": "9000000401"}, {"name": "Fee Mum", "phone": "9000000402"}]';
begin
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values (v_za, 'Fee Campus', 'operator', 'ZZFEE-A', true);
  select id into v_super from public.staff where role = 'super_user' and is_active and deleted_at is null limit 1;
  insert into public.students (student_code, full_name, zone_id) values ('ZZFEE-1', 'Fee One', v_za) returning id into s1;
  update public.students set balance = 100 where id = s1;
  update public.token_settings set contact_fee_on = false, contact_fee = 50 where id;
  update public.recharge_limits set notify_at = 5000, stop_at = 10000 where id;
  za := json_build_object('sub', v_za, 'role', 'authenticated')::text;
  su := json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text;

  -- ------------------------------------------------------------ fee OFF (as today)
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za, true);
  r := r || format(E'\n%s  fee off: campus sees fee 0', case when public.contact_fee_now() = 0 then 'PASS' else 'FAIL' end);
  perform public.set_student_contact(s1, 1::smallint, 'Off Dad', '9000000411');
  reset role;
  select balance into v_n from public.students where id = s1;
  select count(*) into v_m from public.contact_changes where student_id = s1;
  r := r || format(E'\n%s  fee off: adding is free (balance %s) and logged (%s)', case when v_n = 100 and v_m = 1 then 'PASS' else 'FAIL' end, v_n, v_m);

  -- ------------------------------------------------------------ switching it on
  perform set_config('role', 'authenticated', true);
  begin perform public.super_set_contact_fee(true, 50); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  campus can''t switch the fee (%s)', case when v_msg like 'Only super users%' then 'PASS' else 'FAIL' end, v_msg);
  perform set_config('request.jwt.claims', su, true);
  begin perform public.super_set_contact_fee(true, 0); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  fee 0 refused (%s)', case when v_msg like 'The contact fee must be%' then 'PASS' else 'FAIL' end, v_msg);
  begin perform public.super_set_contact_fee(true, 1001); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  fee 1001 refused (%s)', case when v_msg like 'The contact fee must be%' then 'PASS' else 'FAIL' end, v_msg);
  perform public.super_set_contact_fee(true, 50);
  reset role;
  select count(*) into v_n from public.token_setting_changes where setting = 'contact_fee_on' and new_value = 'true' and staff_id = v_super;
  r := r || format(E'\n%s  switching on is logged (%s)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);

  -- ------------------------------------------------------------ fee ON, student page
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za, true);
  r := r || format(E'\n%s  campus sees fee 50', case when public.contact_fee_now() = 50 then 'PASS' else 'FAIL' end);
  -- wrong expected fee → refused, nothing charged
  begin perform public.set_student_contact(s1, 2::smallint, 'Fee Mum', '9000000412', 40); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  app showed 40 but fee is 50 → refused (%s)', case when v_msg like 'The contact fee is now 50%' then 'PASS' else 'FAIL' end, v_msg);
  perform public.set_student_contact(s1, 2::smallint, 'Fee Mum', '9000000412', 50);
  reset role;
  select balance into v_n from public.students where id = s1;
  select count(*) into v_m from public.contact_fees where student_id = s1 and amount = 50;
  r := r || format(E'\n%s  new contact costs 50: balance %s, fee rows %s', case when v_n = 50 and v_m = 1 then 'PASS' else 'FAIL' end, v_n, v_m);
  select count(*) into v_m from public.balance_changes where student_id = s1 and reason = 'contact_fee' and delta = -50;
  r := r || format(E'\n%s  balance log says contact_fee (%s)', case when v_m = 1 then 'PASS' else 'FAIL' end, v_m);

  perform set_config('role', 'authenticated', true);
  perform public.set_student_contact(s1, 2::smallint, 'Mummy', '9000000412', 50);  -- only the name
  perform public.set_student_contact(s1, 2::smallint, 'Mummy', '9000000413', 50);  -- typo fix within 5 min
  reset role;
  select balance into v_n from public.students where id = s1;
  select count(*) into v_m from public.contact_fees where student_id = s1 and amount = 0 and corrects_fee_id is not null;
  r := r || format(E'\n%s  name change free, number fix within 5 min free (balance %s, fix rows %s)', case when v_n = 50 and v_m = 1 then 'PASS' else 'FAIL' end, v_n, v_m);

  -- the slot-1 contact added while the fee was off: changing its number costs the fee
  perform set_config('role', 'authenticated', true);
  perform public.set_student_contact(s1, 1::smallint, 'Off Dad', '9000000414', 50);
  reset role;
  select balance into v_n from public.students where id = s1;
  r := r || format(E'\n%s  changing a number costs 50 (balance %s)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- not enough tokens
  perform set_config('role', 'authenticated', true);
  begin perform public.set_student_contact(s1, 3::smallint, 'Uncle', '9000000415', 50); v_msg := 'ALLOWED'; exception when others then v_msg := sqlerrm; end;
  r := r || format(E'\n%s  0 tokens → refused (%s)', case when v_msg like 'Not enough tokens. Please recharge%' then 'PASS' else 'FAIL' end, v_msg);

  -- undo within 5 minutes: tokens back, previous number back
  reset role;
  select id into v_fee from public.contact_fees where student_id = s1 and slot = 1 and amount = 50;
  perform set_config('role', 'authenticated', true);
  perform public.revert_contact_fee(v_fee);
  reset role;
  select balance into v_n from public.students where id = s1;
  select count(*) into v_m from public.student_contacts where student_id = s1 and slot = 1 and phone = '+919000000411';
  r := r || format(E'\n%s  undo: 50 back (balance %s), old number back (%s)', case when v_n = 50 and v_m = 1 then 'PASS' else 'FAIL' end, v_n, v_m);

  -- ------------------------------------------------------------ fee ON, Add student with card
  perform set_config('role', 'authenticated', true);
  v_res := public.create_student_with_card('ZZFEE-2', 'Fee Two', 'FE0F0001', par2);
  r := r || format(E'\n%s  add student, 2 parents, no recharge → recharge_needed (%s)',
    case when v_res->>'error' = 'recharge_needed' and (v_res->>'need')::numeric = 100 then 'PASS' else 'FAIL' end, v_res->>'message');
  v_res := public.create_student_with_card('ZZFEE-2', 'Fee Two', 'FE0F0001', par2, null, false, 50);
  r := r || format(E'\n%s  recharge 50 < 100 → recharge_needed', case when v_res->>'error' = 'recharge_needed' then 'PASS' else 'FAIL' end);
  v_res := public.create_student_with_card('ZZFEE-2', 'Fee Two', 'FE0F0001', par2, null, false, 70);
  r := r || format(E'\n%s  recharge 70 → invalid_recharge', case when v_res->>'error' = 'invalid_recharge' then 'PASS' else 'FAIL' end);
  v_res := public.create_student_with_card('ZZFEE-2', 'Fee Two', 'FE0F0001', par2, null, false, 200);
  reset role;
  s2 := (v_res->>'student_id')::uuid;
  select balance into v_n from public.students where id = s2;
  select count(*) into v_m from public.contact_fees where student_id = s2 and amount = 50;
  r := r || format(E'\n%s  recharge 200 → saved: balance %s (200 - 2×50), fee rows %s (%s)',
    case when (v_res->>'ok')::boolean and v_n = 100 and v_m = 2 then 'PASS' else 'FAIL' end, v_n, v_m, coalesce(v_res->>'message', 'ok'));
  select count(*) into v_m from public.recharges where student_id = s2 and amount = 200 and staff_id = v_za;
  r := r || format(E'\n%s  the recharge is a normal campus recharge row (%s)', case when v_m = 1 then 'PASS' else 'FAIL' end, v_m);
  select count(*) into v_m from public.balance_changes where student_id = s2 and reason not in ('recharge', 'contact_fee');
  r := r || format(E'\n%s  balance log: only recharge + contact_fee (%s other)', case when v_m = 0 then 'PASS' else 'FAIL' end, v_m);
  select count(*) into v_m from public.student_cards where student_id = s2 and status = 'active';
  r := r || format(E'\n%s  card linked (%s)', case when v_m = 1 then 'PASS' else 'FAIL' end, v_m);

  -- ------------------------------------------------------------ fee ON, Give card
  insert into public.students (student_code, full_name, zone_id) values ('ZZFEE-3', 'Fee Three', v_za) returning id into s3;
  update public.students set balance = 30 where id = s3;
  perform set_config('role', 'authenticated', true);
  v_res := public.assign_card(s3, 'FE0F0002', par1);
  r := r || format(E'\n%s  give card, 30 tokens, 1 parent (50) → recharge_needed, need 20 (%s)',
    case when v_res->>'error' = 'recharge_needed' and (v_res->>'need')::numeric = 20 then 'PASS' else 'FAIL' end, v_res->>'need');
  v_res := public.assign_card(s3, 'FE0F0002', par1, false, 50);
  reset role;
  select balance into v_n from public.students where id = s3;
  r := r || format(E'\n%s  with recharge 50 → saved, balance %s (30 + 50 - 50)', case when (v_res->>'ok')::boolean and v_n = 30 then 'PASS' else 'FAIL' end, v_n);

  -- card move: the old owner's card goes to a student who has tokens; tokens reset FIRST,
  -- so the recharge isn't wiped
  insert into public.students (student_code, full_name, zone_id) values ('ZZFEE-X', 'Fee X', v_za) returning id into sx;
  update public.students set balance = 40 where id = sx;
  perform set_config('role', 'authenticated', true);
  v_res := public.assign_card(sx, 'FE0F0002', par1, true);
  r := r || format(E'\n%s  move card to a student with 40: counts as 0 → recharge_needed, need 50 (%s)',
    case when v_res->>'error' = 'recharge_needed' and (v_res->>'need')::numeric = 50 then 'PASS' else 'FAIL' end, v_res->>'need');
  v_res := public.assign_card(sx, 'FE0F0002', par1, true, 100);
  reset role;
  select balance into v_n from public.students where id = sx;
  select balance into v_m from public.students where id = s3;
  r := r || format(E'\n%s  moved: new owner %s (0 + 100 - 50), old owner %s (%s)',
    case when (v_res->>'ok')::boolean and v_n = 50 and v_m = 0 then 'PASS' else 'FAIL' end, v_n, v_m, coalesce(v_res->>'message', 'ok'));

  -- ------------------------------------------------------------ recharge limit inside Add student
  update public.recharge_limits set notify_at = 10, stop_at = 250 where id;   -- campus already did 200+50+100 today
  perform set_config('role', 'authenticated', true);
  v_res := public.create_student_with_card('ZZFEE-4', 'Fee Four', 'FE0F0003', par1, null, false, 50);
  reset role;
  select count(*) into v_m from public.recharge_limit_alerts where zone_id = v_za and kind = 'stopped';
  r := r || format(E'\n%s  over the campus limit → recharge_limit, paused alert kept (%s), student not added (%s)',
    case when v_res->>'error' = 'recharge_limit' and v_m = 1
              and not exists (select 1 from public.students where student_code = 'ZZFEE-4') then 'PASS' else 'FAIL' end,
    v_m, v_res->>'error');
  -- a super user is never limited
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su, true);
  v_res := public.create_student_with_card('ZZFEE-4', 'Fee Four', 'FE0F0003', par1, v_za, false, 50);
  r := r || format(E'\n%s  super user adds the same student with recharge 50 (%s)',
    case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, coalesce(v_res->>'message', 'ok'));

  -- ------------------------------------------------------------ fee OFF again: as before
  perform public.super_set_contact_fee(false, 50);
  reset role;
  update public.recharge_limits set notify_at = 5000, stop_at = 10000 where id;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za, true);
  v_res := public.create_student_with_card('ZZFEE-5', 'Fee Five', 'FE0F0004', par2);
  r := r || format(E'\n%s  fee off: add student with 2 parents, no recharge (%s)',
    case when (v_res->>'ok')::boolean and (v_res->>'balance')::numeric = 0 then 'PASS' else 'FAIL' end, coalesce(v_res->>'message', 'ok'));
  reset role;

  raise exception 'TEST RESULT: % PASS, % FAIL%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    coalesce(E'\n' || (select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'), '');
end;
$$;
