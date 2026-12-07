-- Push to super users for recharge-limit alerts (migration 20261207094113, owner 2026-12-07).
-- Changes nothing: everything is rolled back (the queued push requests too).
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/super-push.sql
-- Needs: one active super user. Makes its own throwaway campus, students and cards.
do $$
declare
  r       text := '';
  v_za    uuid := gen_random_uuid();
  v_su2   uuid := gen_random_uuid();
  v_super uuid;
  v_s1    uuid;
  c1      text := 'FE0E0011';
  v_res   jsonb;
  v_json  json;
  v_aid   bigint;
  v_n     int;
  v_q0    int;
  v_msg   text;
  za      text;
  su      text;
  su2     text;
begin
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_su2, 'zzpush-' || v_su2 || '@test.invalid', 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_za, 'Push Campus', 'operator', 'ZZPUSH-A', true),
    (v_su2, 'Push Super Two', 'super_user', null, false);   -- inactive super user
  insert into public.students (student_code, full_name, zone_id) values ('ZZPUSH-1', 'Push One', v_za) returning id into v_s1;
  insert into public.student_cards (card_uid, student_id, zone_id, assigned_by, assigned_at) values (c1, v_s1, v_za, v_za, now());
  update public.recharge_limits set notify_at = 100, stop_at = 200 where id;
  select id into v_super from public.staff where role = 'super_user' and is_active and deleted_at is null limit 1;
  insert into public.staff_push_tokens (token, staff_id) values ('zz-inactive-phone', v_su2);
  za  := json_build_object('sub', v_za, 'role', 'authenticated')::text;
  su  := json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text;
  su2 := json_build_object('sub', v_su2, 'role', 'authenticated', 'aal', 'aal2')::text;

  -- 1. A campus can't save an address, nor read the table.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za, true);
  begin
    perform public.super_set_push_token('zz-campus-phone');
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  campus can''t save an address (%s)', case when v_msg like 'Only super users%' then 'PASS' else 'FAIL' end, v_msg);
  begin
    select count(*) into v_n from public.staff_push_tokens;
    v_msg := 'read ' || v_n;
  exception when others then v_msg := 'refused';
  end;
  r := r || format(E'\n%s  campus can''t read addresses (%s)', case when v_msg = 'refused' then 'PASS' else 'FAIL' end, v_msg);

  -- 2. Super user saves two phones; saving again is fine.
  perform set_config('request.jwt.claims', su, true);
  perform public.super_set_push_token('zz-phone-a');
  perform public.super_set_push_token(' zz-phone-b ');
  perform public.super_set_push_token('zz-phone-a');
  reset role;
  select count(*) into v_n from public.staff_push_tokens where staff_id = v_super and token in ('zz-phone-a', 'zz-phone-b');
  r := r || format(E'\n%s  super user has 2 phones saved (%s)', case when v_n = 2 then 'PASS' else 'FAIL' end, v_n);

  -- 3. Campus reaches 100 → alert inserted → push requested once.
  select count(*) into v_q0 from net.http_request_queue where convert_from(body, 'UTF8') like '%limit_alert%';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', za, true);
  v_res := public.campus_recharge_by_card(v_s1, c1, 100);
  reset role;
  select id into v_aid from public.recharge_limit_alerts where zone_id = v_za and kind = 'notify';
  select count(*) - v_q0 into v_n from net.http_request_queue where convert_from(body, 'UTF8') like '%limit_alert%';
  r := r || format(E'\n%s  reaching the alert limit queues 1 push (%s)', case when v_n = 1 and v_aid is not null then 'PASS' else 'FAIL' end, v_n);

  -- 4. Claim: both active phones, not the inactive super user's; second claim gives nothing.
  v_json := public.claim_limit_alert_push(v_aid);
  r := r || format(E'\n%s  claim lists the 2 active phones only (%s)',
    case when json_array_length(v_json->'tokens') = 2 and (v_json->'tokens')::text not like '%inactive%'
              and v_json->>'kind' = 'notify' and v_json->>'zone' = 'ZZPUSH-A' then 'PASS' else 'FAIL' end,
    v_json->'tokens');
  r := r || format(E'\n%s  second claim sends nothing', case when public.claim_limit_alert_push(v_aid) is null then 'PASS' else 'FAIL' end);

  -- 5. Refused twice → ONE 'stopped' push only.
  perform set_config('role', 'authenticated', true);
  v_res := public.campus_recharge_by_card(v_s1, c1, 200);
  v_res := public.campus_recharge_by_card(v_s1, c1, 200);
  reset role;
  select count(*) - v_q0 into v_n from net.http_request_queue where convert_from(body, 'UTF8') like '%limit_alert%';
  r := r || format(E'\n%s  2 refused tries → 1 more push, 2 in all (%s)', case when v_n = 2 and not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_n);

  -- 6. Address moves to whoever saves it last; logout clears only your own.
  update public.staff set is_active = true where id = v_su2;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su2, true);
  perform public.super_set_push_token('zz-phone-b');
  perform public.super_clear_push_token('zz-phone-a');   -- not theirs: nothing happens
  reset role;
  select count(*) into v_n from public.staff_push_tokens where token = 'zz-phone-b' and staff_id = v_su2;
  r := r || format(E'\n%s  phone B moved to the other super user (%s)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);
  select count(*) into v_n from public.staff_push_tokens where token = 'zz-phone-a';
  r := r || format(E'\n%s  clearing someone else''s phone does nothing (%s)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', su, true);
  perform public.super_clear_push_token('zz-phone-a');
  reset role;
  select count(*) into v_n from public.staff_push_tokens where token = 'zz-phone-a';
  r := r || format(E'\n%s  logout clears own phone (%s left)', case when v_n = 0 then 'PASS' else 'FAIL' end, v_n);

  -- 7. Apps can't call the server-only functions.
  perform set_config('role', 'authenticated', true);
  begin
    perform public.claim_limit_alert_push(v_aid);
    v_msg := 'ALLOWED';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  app can''t claim pushes (%s)', case when v_msg like 'permission denied%' then 'PASS' else 'FAIL' end, v_msg);
  reset role;

  raise exception 'TEST RESULT: % PASS, % FAIL%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    coalesce(E'\n' || (select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'), '');
end;
$$;
