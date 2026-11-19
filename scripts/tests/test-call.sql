-- Parent "test call" rules (2026-11-19). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/test-call.sql
-- Needs: at least 2 parent accounts.
do $$
declare
  r text := '';
  v_p1 uuid; v_p2 uuid;
  v_id uuid;
  v_msg text;
  v_n int;
begin
  select id into v_p1 from public.parents order by created_at limit 1;
  select id into v_p2 from public.parents where id <> v_p1 order by created_at limit 1;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_p1, 'role', 'authenticated')::text, true);

  -- 1. No push address: refused in plain words.
  begin
    perform public.parent_start_test_call('');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s no token: %s', case when v_msg like 'This phone can''t receive calls yet%' then 'PASS' else 'FAIL' end, left(v_msg, 50));

  -- 2. With a push address: a test call is made and the address is saved.
  v_id := public.parent_start_test_call('test-token-123');
  r := r || format(E'\n%s started, token saved: %s',
    case when exists (select 1 from public.test_calls where id = v_id and parent_id = v_p1)
              and (select push_token from public.parents where id = v_p1) = 'test-token-123' then 'PASS' else 'FAIL' end, v_id is not null);

  -- 3. Again within 30 seconds: refused.
  begin
    perform public.parent_start_test_call('test-token-123');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s again at once: %s', case when v_msg like 'A test call is already on its way%' then 'PASS' else 'FAIL' end, left(v_msg, 45));

  -- 4. The app can't send pushes itself, nor write the table directly.
  begin
    perform public.claim_test_call_push(v_id);
    v_msg := 'ok';
  exception when others then v_msg := 'refused';
  end;
  r := r || format(E'\n%s app calls claim_test_call_push: %s', case when v_msg = 'refused' then 'PASS' else 'FAIL' end, v_msg);
  begin
    insert into public.test_calls (parent_id) values (v_p1);
    v_msg := 'ok';
  exception when others then v_msg := 'refused';
  end;
  r := r || format(E'\n%s app inserts a test call row: %s', case when v_msg = 'refused' then 'PASS' else 'FAIL' end, v_msg);

  -- 5. Another parent can't see or answer it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_p2, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.test_calls where id = v_id;
  perform public.parent_answer_test_call(v_id);
  perform set_config('request.jwt.claims', json_build_object('sub', v_p1, 'role', 'authenticated')::text, true);
  r := r || format(E'\n%s other parent sees %s rows, can''t answer',
    case when v_n = 0 and (select answered_at from public.test_calls where id = v_id) is null then 'PASS' else 'FAIL' end, v_n);

  -- 6. The owner answers it.
  perform public.parent_answer_test_call(v_id);
  r := r || format(E'\n%s owner answers: %s', case when (select answered_at from public.test_calls where id = v_id) is not null then 'PASS' else 'FAIL' end,
    (select answered_at is not null from public.test_calls where id = v_id));

  -- 7. The push function claims it once only.
  reset role;
  r := r || format(E'\n%s claimed once: first %s, second %s',
    case when public.claim_test_call_push(v_id) is not null and public.claim_test_call_push(v_id) is null then 'PASS' else 'FAIL' end,
    'sent', 'nothing');

  raise exception 'TEST RESULT: %', r;
end $$;
