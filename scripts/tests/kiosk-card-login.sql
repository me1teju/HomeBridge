-- Kiosk card login (2026-12-12): kiosks.login_mode, kiosk_card_login, the guard in
-- kiosk_student_login, logout 'card_removed' (ends the call), set_kiosk_login_mode.
-- Needs migration 20261212100000_kiosk_card_login.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/kiosk-card-login.sql
do $$
declare
  r       text := '';
  v_za    uuid := gen_random_uuid();   -- campus A
  v_zb    uuid := gen_random_uuid();   -- campus B
  v_ka    uuid := gen_random_uuid();   -- kiosk A's phone login
  v_kb    uuid := gen_random_uuid();   -- kiosk B's phone login
  v_kia   uuid;                        -- kiosk A
  v_kib   uuid;                        -- kiosk B
  v_super uuid;
  v_s1 uuid; v_s2 uuid; v_s3 uuid; v_sb uuid;
  v_res   jsonb;
  v_json  json;
  v_sess  uuid;
  v_call  uuid;
  v_txt   text;
  v_n     int;
  c1 text := 'CC000001';   -- student 1, active
  c2 text := 'CC000002';   -- student 2, blocked card
  c3 text := 'CC000003';   -- free card (no student)
  c4 text := 'CC000004';   -- student 3 (blocked student)
  cb text := 'CC0000B1';   -- campus B student
begin
  insert into auth.users (id, email, aud, role) values
    (v_za, 'zone-' || v_za || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_zb, 'zone-' || v_zb || '@zones.homebridge.invalid', 'authenticated', 'authenticated'),
    (v_ka, null, 'authenticated', 'authenticated'),
    (v_kb, null, 'authenticated', 'authenticated');
  insert into public.staff (id, full_name, role, login_id, is_active) values
    (v_za, 'Card Login Zone A', 'operator', 'ZZCL-A', true),
    (v_zb, 'Card Login Zone B', 'operator', 'ZZCL-B', true);
  insert into public.kiosks (name, operator_id, auth_user_id) values ('ZZ Card Kiosk A', v_za, v_ka)
  returning id into v_kia;
  insert into public.kiosks (name, operator_id, auth_user_id) values ('ZZ Card Kiosk B', v_zb, v_kb)
  returning id into v_kib;
  insert into public.students (student_code, full_name, zone_id) values ('ZZCL-1', 'Card Login One', v_za) returning id into v_s1;
  insert into public.students (student_code, full_name, zone_id) values ('ZZCL-2', 'Card Login Two', v_za) returning id into v_s2;
  insert into public.students (student_code, full_name, zone_id, is_blocked) values ('ZZCL-3', 'Card Login Three', v_za, true) returning id into v_s3;
  insert into public.students (student_code, full_name, zone_id) values ('ZZCL-B', 'Card Login B', v_zb) returning id into v_sb;
  insert into public.student_cards (card_uid, student_id, zone_id) values (c1, v_s1, v_za), (c4, v_s3, v_za), (cb, v_sb, v_zb);
  insert into public.student_cards (card_uid, student_id, zone_id, status, blocked_at, blocked_reason)
  values (c2, v_s2, v_za, 'blocked', now(), 'lost');
  insert into public.student_cards (card_uid, zone_id) values (c3, v_za);
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;

  -- ---------------------------------------------------------------- default
  select login_mode into v_txt from public.kiosks where id = v_kia;
  r := r || format(E'\n%s  new kiosk starts on login_mode %s', case when v_txt = 'id' then 'PASS' else 'FAIL' end, v_txt);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);

  v_json := public.kiosk_status(null);
  r := r || format(E'\n%s  kiosk_status sends login_mode: %s',
    case when v_json->>'login_mode' = 'id' then 'PASS' else 'FAIL' end, v_json->>'login_mode');

  -- 'id' kiosk: typed ID works exactly as before, card refused.
  v_json := public.kiosk_student_login('zzcl-1');
  r := r || format(E'\n%s  id kiosk: typed ID logs in', case when v_json->>'session_id' is not null then 'PASS' else 'FAIL' end);
  v_res := public.kiosk_card_login(c1);
  r := r || format(E'\n%s  id kiosk: card refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');

  -- Kiosks can't change their own mode.
  begin
    perform public.set_kiosk_login_mode(v_kia, 'card');
    r := r || E'\nFAIL  kiosk phone changed its own login mode';
  exception when others then
    r := r || format(E'\nPASS  kiosk phone can''t change login mode: %s', sqlerrm);
  end;

  -- Campus (operator) can't change it either.
  perform set_config('request.jwt.claims', json_build_object('sub', v_za, 'role', 'authenticated')::text, true);
  begin
    perform public.set_kiosk_login_mode(v_kia, 'card');
    r := r || E'\nFAIL  campus changed a kiosk''s login mode';
  exception when others then
    r := r || format(E'\nPASS  campus can''t change login mode: %s', sqlerrm);
  end;

  -- Super user can.
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.set_kiosk_login_mode(v_kia, 'nonsense');
    r := r || E'\nFAIL  a wrong mode was accepted';
  exception when others then
    r := r || format(E'\nPASS  wrong mode refused: %s', sqlerrm);
  end;
  perform public.set_kiosk_login_mode(v_kia, 'card');
  select login_mode into v_txt from public.kiosks where id = v_kia;
  r := r || format(E'\n%s  super user set card mode (%s)', case when v_txt = 'card' then 'PASS' else 'FAIL' end, v_txt);

  -- ---------------------------------------------------------------- card kiosk
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  begin
    perform public.kiosk_student_login('ZZCL-1');
    r := r || E'\nFAIL  card kiosk ALLOWED a typed ID';
  exception when others then
    r := r || format(E'\nPASS  card kiosk refuses typed ID: %s', sqlerrm);
  end;

  v_res := public.kiosk_card_login('cc:00:00:01');   -- lower case with colons is fine
  v_sess := (v_res->>'session_id')::uuid;
  r := r || format(E'\n%s  card logs in (student %s)',
    case when (v_res->>'ok')::boolean and v_res->'student'->>'code' = 'ZZCL-1' then 'PASS' else 'FAIL' end,
    v_res->'student'->>'code');
  reset role;   -- kiosk phones can't read tables: check as the owner
  select count(*) into v_n from public.kiosk_sessions where id = v_sess and login_via = 'card';
  r := r || format(E'\n%s  session marked as card login', case when v_n = 1 then 'PASS' else 'FAIL' end);
  select count(*) into v_n from public.kiosk_sessions where kiosk_id = v_kia and ended_at is null;
  r := r || format(E'\n%s  only one open session on the kiosk (%s)', case when v_n = 1 then 'PASS' else 'FAIL' end, v_n);
  perform set_config('role', 'authenticated', true);

  v_res := public.kiosk_card_login(c2);
  r := r || format(E'\n%s  blocked card refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');
  v_res := public.kiosk_card_login(c3);
  r := r || format(E'\n%s  free card refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');
  v_res := public.kiosk_card_login('DEADBEEF');
  r := r || format(E'\n%s  unknown card refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');
  v_res := public.kiosk_card_login('xyz');
  r := r || format(E'\n%s  bad card number refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');
  v_res := public.kiosk_card_login(c4);
  r := r || format(E'\n%s  blocked student refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');
  v_res := public.kiosk_card_login(cb);
  r := r || format(E'\n%s  other campus card refused: %s', case when not (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end, v_res->>'message');
  reset role;   -- kiosk phones can't read tables: check as the owner
  select count(*) into v_n from public.kiosk_sessions where id = v_sess and ended_at is null;
  r := r || format(E'\n%s  refused cards didn''t end the logged-in session', case when v_n = 1 then 'PASS' else 'FAIL' end);

  -- Card taken out during a call: logout ends the call too.
  reset role;
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at)
  values (v_s1, v_kia, 'audio', 'connected', now()) returning id into v_call;
  perform set_config('role', 'authenticated', true);
  perform public.kiosk_student_logout(v_sess, 'card_removed');
  reset role;   -- kiosk phones can't read tables: check as the owner
  select end_reason into v_txt from public.kiosk_sessions where id = v_sess;
  r := r || format(E'\n%s  card out: session ended as %s', case when v_txt = 'card_removed' then 'PASS' else 'FAIL' end, v_txt);
  select status into v_txt from public.calls where id = v_call;
  r := r || format(E'\n%s  card out: call ended (status %s)', case when v_txt not in ('ringing', 'connected') then 'PASS' else 'FAIL' end, v_txt);
  perform set_config('role', 'authenticated', true);

  -- A normal logout does NOT touch calls (old behaviour).
  v_res := public.kiosk_card_login(c1);
  v_sess := (v_res->>'session_id')::uuid;
  reset role;
  insert into public.calls (student_id, kiosk_id, call_type, status, connected_at)
  values (v_s1, v_kia, 'audio', 'connected', now()) returning id into v_call;
  perform set_config('role', 'authenticated', true);
  perform public.kiosk_student_logout(v_sess, 'logout');
  reset role;   -- kiosk phones can't read tables: check as the owner
  select status into v_txt from public.calls where id = v_call;
  r := r || format(E'\n%s  plain logout leaves the call alone (status %s)', case when v_txt = 'connected' then 'PASS' else 'FAIL' end, v_txt);
  perform set_config('role', 'authenticated', true);

  -- Another kiosk can't log out / end calls of kiosk A's session.
  reset role;
  update public.kiosks set login_mode = 'id_or_card' where id = v_kib;
  perform set_config('role', 'authenticated', true);
  v_res := public.kiosk_card_login(c1);   -- on kiosk A again (call above still "connected" at kiosk A: allowed, same kiosk)
  v_sess := (v_res->>'session_id')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', v_kb, 'role', 'authenticated')::text, true);
  perform public.kiosk_student_logout(v_sess, 'card_removed');
  reset role;   -- kiosk phones can't read tables: check as the owner
  select status into v_txt from public.calls where id = v_call;
  r := r || format(E'\n%s  other kiosk can''t end it (call %s)', case when v_txt = 'connected' then 'PASS' else 'FAIL' end, v_txt);
  perform set_config('role', 'authenticated', true);

  -- Kiosk B is on 'id_or_card': both ways work for its own campus's student.
  v_res := public.kiosk_card_login(cb);
  r := r || format(E'\n%s  id_or_card kiosk: card logs in', case when (v_res->>'ok')::boolean then 'PASS' else 'FAIL' end);
  v_json := public.kiosk_student_login('ZZCL-B');
  r := r || format(E'\n%s  id_or_card kiosk: typed ID logs in', case when v_json->>'session_id' is not null then 'PASS' else 'FAIL' end);

  -- Back to 'id' = old system.
  perform set_config('request.jwt.claims', json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.set_kiosk_login_mode(v_kia, 'id');
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  v_json := public.kiosk_student_login('ZZCL-2');
  r := r || format(E'\n%s  back on id: typed ID works again', case when v_json->>'session_id' is not null then 'PASS' else 'FAIL' end);

  -- Logged out visitors can't call it at all.
  perform set_config('role', 'anon', true);
  begin
    perform public.kiosk_card_login(c1);
    r := r || E'\nFAIL  logged-out visitor was ALLOWED';
  exception when others then
    r := r || format(E'\nPASS  logged out refused: %s', sqlerrm);
  end;
  reset role;

  -- Too many wrong cards → limited.
  update public.kiosks set login_mode = 'card' where id = v_kia;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ka, 'role', 'authenticated')::text, true);
  for v_n in 1..25 loop
    v_res := public.kiosk_card_login('DEADBEEF');
  end loop;
  v_res := public.kiosk_card_login(c1);
  r := r || format(E'\n%s  after 25 wrong cards even a good card waits: %s',
    case when not (v_res->>'ok')::boolean and v_res->>'message' like 'Too many%' then 'PASS' else 'FAIL' end, v_res->>'message');
  reset role;

  -- The error text that carries the result out is cut after ~1000 characters:
  -- send the number of passes, then every line that isn't a PASS.
  raise exception 'TEST RESULT: % PASS, % other%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l <> '' and l not like 'PASS%'),
    coalesce(E'\n' || (select string_agg(l, E'\n') from regexp_split_to_table(r, E'\n') l
                        where l <> '' and l not like 'PASS%'), '');
end $$;
