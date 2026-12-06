-- Parent sign-up needs a student contact (2026-11-25): register_parent only accepts a
-- phone number that is a contact of a student who isn't deleted.
-- Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/parent-signup-contact.sql
do $$
declare
  r text := '';
  u1 uuid := gen_random_uuid();  -- number not on any student
  u2 uuid := gen_random_uuid();  -- number only on a deleted student
  u3 uuid := gen_random_uuid();  -- number on a live student
  s_live uuid;
  s_gone uuid;
  v_msg text;
begin
  insert into auth.users (id, email, aud, role, email_confirmed_at) values
    (u1, 'zzsignup1@example.invalid', 'authenticated', 'authenticated', now()),
    (u2, 'zzsignup2@example.invalid', 'authenticated', 'authenticated', now()),
    (u3, 'zzsignup3@example.invalid', 'authenticated', 'authenticated', now());
  insert into public.students (student_code, full_name) values ('ZZSIGN-01', 'Signup Live') returning id into s_live;
  insert into public.students (student_code, full_name, deleted_at) values ('ZZSIGN-02', 'Signup Gone', now()) returning id into s_gone;
  insert into public.student_contacts (student_id, slot, contact_name, phone) values
    (s_live, 1, 'Live Parent', '+910000099903'),
    (s_gone, 1, 'Gone Parent', '+910000099902');

  perform set_config('role', 'authenticated', true);

  -- 1. Number that no student has: refused.
  perform set_config('request.jwt.claims', json_build_object('sub', u1, 'role', 'authenticated')::text, true);
  begin
    perform public.register_parent('0000099901', 'Stranger');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s not a contact: %s', case when v_msg like 'This number isn''t added to any student%' then 'PASS' else 'FAIL' end, v_msg);

  -- 2. Number only on a deleted student: refused.
  perform set_config('request.jwt.claims', json_build_object('sub', u2, 'role', 'authenticated')::text, true);
  begin
    perform public.register_parent('0000099902', 'Gone Parent');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s deleted student only: %s', case when v_msg like 'This number isn''t added to any student%' then 'PASS' else 'FAIL' end, v_msg);

  -- 3. Before login (anon), "can this number sign up?": no / no / yes / bad format.
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  begin
    v_msg := coalesce(public.parent_signup_status('0000099901') ->> 'error', 'ok');  -- returns, doesn't raise (2026-12-05)
    null;
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s check, not a contact: %s', case when v_msg like 'This number isn''t added%' then 'PASS' else 'FAIL' end, left(v_msg, 40));
  begin
    v_msg := coalesce(public.parent_signup_status('0000099902') ->> 'error', 'ok');  -- returns, doesn't raise (2026-12-05)
    null;
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s check, deleted student only: %s', case when v_msg like 'This number isn''t added%' then 'PASS' else 'FAIL' end, left(v_msg, 40));
  begin
    v_msg := coalesce(public.parent_signup_status('+91 00000 99903') ->> 'error', 'ok');  -- returns, doesn't raise (2026-12-05)
    null;
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s check, live contact: %s', case when v_msg = 'ok' then 'PASS' else 'FAIL' end, left(v_msg, 40));
  begin
    v_msg := coalesce(public.parent_signup_status('12345') ->> 'error', 'ok');  -- returns, doesn't raise (2026-12-05)
    null;
  exception when others then v_msg := sqlerrm;
  end;
  r := r || format(E'\n%s check, bad number: %s', case when v_msg like 'Please enter a 10-digit%' then 'PASS' else 'FAIL' end, v_msg);

  -- 4. Number on a live student, no name given: accepted, name = the contact name.
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u3, 'role', 'authenticated')::text, true);
  begin
    perform public.register_parent('0000099903', '');
    v_msg := 'ok';
  exception when others then v_msg := sqlerrm;
  end;
  reset role;
  r := r || format(E'\n%s live contact, no name: %s, name %s', case when v_msg = 'ok' and (select full_name from public.parents where id = u3) = 'Live Parent' then 'PASS' else 'FAIL' end, v_msg, (select full_name from public.parents where id = u3));

  -- 5. Same number again (now taken): the check says it already has an account.
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  begin
    v_msg := coalesce(public.parent_signup_status('0000099903') ->> 'error', 'ok');  -- returns, doesn't raise (2026-12-05)
    null;
  exception when others then v_msg := sqlerrm;
  end;
  reset role;
  r := r || format(E'\n%s check, number taken: %s', case when v_msg like 'This phone number already has an account%' then 'PASS' else 'FAIL' end, left(v_msg, 45));

  raise exception 'TEST RESULT: %', r;
end;
$$;
