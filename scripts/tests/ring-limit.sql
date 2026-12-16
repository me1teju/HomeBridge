-- Ring limit (migration 20261206151439, owner 2026-12-06): at most 5 UNANSWERED rings from the same
-- student to the same contact in 10 minutes; the 6th call start or "Add person" is refused.
-- Since 2026-12-16 (migration 20261216064002, audit run 2 lead 6) every ring is logged in call_rings,
-- so re-rings of someone who answered earlier in the call count too (check 6).
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/ring-limit.sql
-- Needs: one paired, enabled kiosk. Makes its own throwaway student.
do $$
declare
  r      text := '';
  k1     record;
  s1     uuid;
  sess1  uuid;
  v_json json;
  v_call uuid;
  v_msg  text;
  v_ok   boolean := true;
  i      int;
begin
  select id, auth_user_id into k1 from public.kiosks where auth_user_id is not null and is_enabled order by paired_at desc limit 1;
  update public.calls set status = 'ended', ended_at = now() where status in ('ringing', 'connected');
  update public.kiosk_sessions set ended_at = now() where ended_at is null;

  insert into public.students (student_code, full_name) values ('ZZRING-01', 'Ring Test') returning id into s1;
  update public.students set balance = 100 where id = s1;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s1, 1, 'Ring Dad',   '+919000000201'),
    (s1, 2, 'Ring Mum',   '+919000000202'),
    (s1, 3, 'Ring Uncle', '+919000000203'),
    (s1, 4, 'Ring Aunt',  '+919000000204');
  insert into public.kiosk_sessions (kiosk_id, student_id) values (k1.id, s1) returning id into sess1;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', k1.auth_user_id, 'role', 'authenticated')::text, true);

  -- 1. Five unanswered calls to Dad are allowed (each new start ends the previous one, unanswered).
  for i in 1..5 loop
    begin
      perform public.kiosk_start_call(sess1, 1, 'audio');
    exception when others then v_ok := false; v_msg := sqlerrm;
    end;
  end loop;
  r := r || format(E'\n%s  5 unanswered calls to the same contact are allowed%s',
    case when v_ok then 'PASS' else 'FAIL' end, coalesce(' (' || v_msg || ')', ''));

  -- 2. The 6th is refused with a plain message.
  begin
    perform public.kiosk_start_call(sess1, 1, 'audio');
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  the 6th is refused (%s)',
    case when v_msg like 'Ring Dad isn''t answering. Please try again after %' then 'PASS' else 'FAIL' end, v_msg);

  -- 3. Another contact can still be called.
  begin
    v_json := public.kiosk_start_call(sess1, 2, 'audio');
    v_call := (v_json ->> 'call_id')::uuid;
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  another contact can still be called (%s)', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  -- 4. An answered call doesn't count: once one of Dad's calls was answered, Dad can be called again.
  reset role;
  update public.call_participants cp set meter_started_at = now(), joined_at = now()
   where cp.id = (select cp2.id from public.call_participants cp2 join public.calls c on c.id = cp2.call_id
                   where c.student_id = s1 and cp2.contact_slot = 1 order by cp2.invited_at limit 1);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.kiosk_start_call(sess1, 1, 'audio');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  answered calls don''t count (only 4 unanswered left, so Dad can be called: %s)',
    case when v_msg = 'ok' then 'PASS' else 'FAIL' end, v_msg);

  -- 5. Re-ringing inside a running call counts too: Mum answers, Uncle is added and declines 5 times.
  v_json := public.kiosk_start_call(sess1, 2, 'audio');
  v_call := (v_json ->> 'call_id')::uuid;
  reset role;
  update public.calls set status = 'connected', connected_at = now() where id = v_call;
  update public.call_participants set outcome = 'joined', joined_at = now(), meter_started_at = now()
   where call_id = v_call and contact_slot = 2;
  perform set_config('role', 'authenticated', true);
  v_ok := true;
  for i in 1..5 loop
    begin
      perform public.kiosk_add_to_call(v_call, 3);
    exception when others then v_ok := false; v_msg := sqlerrm;
    end;
    reset role;
    update public.call_participants set outcome = 'declined' where call_id = v_call and contact_slot = 3;
    perform set_config('role', 'authenticated', true);
  end loop;
  begin
    perform public.kiosk_add_to_call(v_call, 3);
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s  re-adding the same person: 5 rings allowed, the 6th refused (%s)',
    case when v_ok and v_msg like 'Ring Uncle isn''t answering%' then 'PASS' else 'FAIL' end, v_msg);

  -- 6. (audit run 2, lead 6) Aunt answers once, leaves, and is then re-added and declines again
  --    and again in the same call: those rings count too, the 6th is refused.
  reset role;
  insert into public.call_participants (call_id, contact_slot, phone, is_added)
  values (v_call, 4, '+919000000204', true);
  update public.call_participants set outcome = 'joined', joined_at = now(), meter_started_at = now()
   where call_id = v_call and contact_slot = 4;
  update public.call_participants set left_at = now()
   where call_id = v_call and contact_slot = 4;
  perform set_config('role', 'authenticated', true);
  v_ok := true;
  for i in 1..5 loop
    begin
      perform public.kiosk_add_to_call(v_call, 4);
    exception when others then v_ok := false; v_msg := sqlerrm;
    end;
    reset role;
    update public.call_participants set outcome = 'declined' where call_id = v_call and contact_slot = 4;
    perform set_config('role', 'authenticated', true);
  end loop;
  begin
    perform public.kiosk_add_to_call(v_call, 4);
    v_msg := 'allowed';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'
%s  re-adding someone who answered earlier: 5 rings allowed, the 6th refused (%s)',
    case when v_ok and v_msg like 'Ring Aunt isn''t answering%' then 'PASS' else 'FAIL' end, v_msg);

  -- 7. The helpers can't be called by the apps.
  reset role;
  r := r || format(E'\n%s  ring-limit helpers are server-only',
    case when not has_function_privilege('authenticated', 'public.unanswered_rings(uuid, text)', 'EXECUTE')
          and not has_function_privilege('authenticated', 'public.ring_limit_check(uuid, text, text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.ring_limit_check(uuid, text, text)', 'EXECUTE')
         then 'PASS' else 'FAIL' end);
  r := r || format(E'
%s  call_rings can''t be read or written by the apps',
    case when not has_table_privilege('authenticated', 'public.call_rings', 'SELECT')
          and not has_table_privilege('authenticated', 'public.call_rings', 'INSERT')
          and not has_table_privilege('anon', 'public.call_rings', 'SELECT')
         then 'PASS' else 'FAIL' end);

  raise exception 'TEST RESULT: % passed, % failed%',
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'PASS%'),
    (select count(*) from regexp_split_to_table(r, E'\n') l where l like 'FAIL%'),
    r;
end;
$$;
