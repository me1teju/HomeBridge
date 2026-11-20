-- iPhone ringing address rules (2026-11-20). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/ios-voip.sql
-- Needs: at least 2 parent accounts.
do $$
declare
  r text := '';
  v_p1 uuid; v_p2 uuid;
  v_id uuid;
  v_msg text;
  v_j json;
  p public.parents;
begin
  select id into v_p1 from public.parents order by created_at limit 1;
  select id into v_p2 from public.parents where id <> v_p1 order by created_at limit 1;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_p1, 'role', 'authenticated')::text, true);

  -- 1. iPhone saves both addresses: the VoIP address counts.
  perform public.parent_set_voip_token('voip-A', 'fcm-A');
  reset role;
  select * into p from public.parents where id = v_p1;
  r := r || format(E'\n%s saved: voip=%s push=%s used=%s',
    case when p.voip_token = 'voip-A' and p.push_token = 'fcm-A' and public.parent_voip_token(p) = 'voip-A' then 'PASS' else 'FAIL' end,
    p.voip_token, p.push_token, public.parent_voip_token(p));

  -- 2. Test call push carries the VoIP address (and still the Firebase one).
  perform set_config('role', 'authenticated', true);
  v_id := public.parent_start_test_call('fcm-A');
  reset role;
  v_j := public.claim_test_call_push(v_id);
  r := r || format(E'\n%s test call push: %s',
    case when v_j->>'voip' = 'voip-A' and v_j->>'token' = 'fcm-A' then 'PASS' else 'FAIL' end, v_j);

  -- 3. Parent logs in on an Android phone (new Firebase address): the iPhone stops counting.
  perform set_config('role', 'authenticated', true);
  perform public.parent_set_push_token('fcm-ANDROID');
  reset role;
  select * into p from public.parents where id = v_p1;
  r := r || format(E'\n%s moved to Android: voip used=%s',
    case when public.parent_voip_token(p) is null then 'PASS' else 'FAIL' end, coalesce(public.parent_voip_token(p), 'none'));

  -- 4. Back on the iPhone, then another parent logs in on the same iPhone: taken from parent 1.
  perform set_config('role', 'authenticated', true);
  perform public.parent_set_voip_token('voip-A', 'fcm-A');
  perform set_config('request.jwt.claims', json_build_object('sub', v_p2, 'role', 'authenticated')::text, true);
  perform public.parent_set_voip_token('voip-A', 'fcm-A2');
  reset role;
  r := r || format(E'\n%s same iPhone, other parent: p1 voip=%s, p2 voip=%s',
    case when (select voip_token from public.parents where id = v_p1) is null
              and (select voip_token from public.parents where id = v_p2) = 'voip-A' then 'PASS' else 'FAIL' end,
    coalesce((select voip_token from public.parents where id = v_p1), 'none'),
    (select voip_token from public.parents where id = v_p2));

  -- 5. Empty = forget it (push_token kept).
  perform set_config('role', 'authenticated', true);
  perform public.parent_set_voip_token('', '');
  reset role;
  r := r || format(E'\n%s forget: voip=%s push=%s',
    case when (select voip_token from public.parents where id = v_p2) is null
              and (select push_token from public.parents where id = v_p2) = 'fcm-A2' then 'PASS' else 'FAIL' end,
    coalesce((select voip_token from public.parents where id = v_p2), 'none'), (select push_token from public.parents where id = v_p2));

  -- 6. VoIP address without a Firebase address: refused in plain words.
  perform set_config('role', 'authenticated', true);
  begin
    perform public.parent_set_voip_token('voip-B', '');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s voip without push: %s', case when v_msg like 'This phone can''t receive calls yet%' then 'PASS' else 'FAIL' end, left(v_msg, 45));

  -- 7. The app can't write the columns directly or read the helper.
  begin
    update public.parents set voip_token = 'hack' where id = v_p2;
    v_msg := case when found then 'ok' else 'no rows' end;
  exception when others then v_msg := 'refused';
  end;
  r := r || format(E'\n%s app writes voip_token directly: %s', case when v_msg <> 'ok' then 'PASS' else 'FAIL' end, v_msg);
  begin
    perform public.claim_incoming_call_push(gen_random_uuid());
    v_msg := 'ok';
  exception when others then v_msg := 'refused';
  end;
  r := r || format(E'\n%s app calls claim_incoming_call_push: %s', case when v_msg = 'refused' then 'PASS' else 'FAIL' end, v_msg);

  -- 8. Not logged in: refused.
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  begin
    perform public.parent_set_voip_token('voip-C', 'fcm-C');
    v_msg := 'ok';
  exception when others then v_msg := 'refused';
  end;
  r := r || format(E'\n%s anon sets voip: %s', case when v_msg = 'refused' then 'PASS' else 'FAIL' end, v_msg);

  -- 9. An Android parent (no VoIP address): claim gives voip = null, token unchanged.
  reset role;
  update public.parents set push_token = 'fcm-ANDROID', voip_token = null, voip_push_token = null where id = v_p1;
  insert into public.test_calls (parent_id, created_at) values (v_p1, now()) returning id into v_id;
  v_j := public.claim_test_call_push(v_id);
  r := r || format(E'\n%s Android parent push: %s',
    case when v_j->>'token' = 'fcm-ANDROID' and (v_j->>'voip') is null then 'PASS' else 'FAIL' end, v_j);

  raise exception 'TEST RESULT: %', r;
end $$;
