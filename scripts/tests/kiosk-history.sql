-- kiosk_recent_calls (kiosk Call history screen). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/kiosk-history.sql
-- Needs: at least two paired kiosks and a student with calls in the last 7 days.
do $$
declare
  r text := '';
  v_k1 record; v_k2 record;
  v_student uuid;
  v_sess uuid;
  v_json json;
  v_expected int;
begin
  -- The student with the most calls this week, and two paired kiosks.
  select student_id into v_student from public.calls
   where created_at > now() - interval '7 days' group by student_id order by count(*) desc limit 1;
  select id, auth_user_id into v_k1 from public.kiosks where auth_user_id is not null order by paired_at desc limit 1;
  select id, auth_user_id into v_k2 from public.kiosks where auth_user_id is not null and id <> v_k1.id limit 1;
  select count(*) into v_expected from public.calls where student_id = v_student and created_at > now() - interval '7 days';

  -- Log the student in on kiosk 1 (ends any other open session of theirs first: one kiosk at a time).
  update public.kiosk_sessions set ended_at = now(), end_reason = 'test' where student_id = v_student and ended_at is null;
  insert into public.kiosk_sessions (kiosk_id, student_id) values (v_k1.id, v_student) returning id into v_sess;

  -- 1. Kiosk 1 sees the history.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_k1.auth_user_id, 'role', 'authenticated')::text, true);
  v_json := public.kiosk_recent_calls(v_sess);
  r := r || format(E'\n%s  own kiosk: %s calls returned (expected %s)',
    case when json_array_length(v_json) = least(v_expected, 100) then 'PASS' else 'FAIL' end, json_array_length(v_json), v_expected);
  r := r || format(E'\n      first row: %s', left((v_json->0)::text, 300));

  -- 2. Another kiosk can't read this session's history.
  perform set_config('request.jwt.claims', json_build_object('sub', v_k2.auth_user_id, 'role', 'authenticated')::text, true);
  begin
    perform public.kiosk_recent_calls(v_sess);
    r := r || E'\nFAIL  other kiosk was ALLOWED';
  exception when others then
    r := r || format(E'\nPASS  other kiosk refused: %s', sqlerrm);
  end;

  -- 3. Logged out: refused (no permission at all).
  perform set_config('role', 'anon', true);
  begin
    perform public.kiosk_recent_calls(v_sess);
    r := r || E'\nFAIL  logged-out visitor was ALLOWED';
  exception when others then
    r := r || format(E'\nPASS  logged out refused: %s', sqlerrm);
  end;
  reset role;

  -- 4. After logout the session no longer works.
  update public.kiosk_sessions set ended_at = now() where id = v_sess;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_k1.auth_user_id, 'role', 'authenticated')::text, true);
  begin
    perform public.kiosk_recent_calls(v_sess);
    r := r || E'\nFAIL  ended session was ALLOWED';
  exception when others then
    r := r || format(E'\nPASS  ended session refused: %s', sqlerrm);
  end;
  reset role;

  raise exception 'TEST RESULT: %', r;
end $$;
