-- A few rows that production already has and that some of scripts/tests/ borrow:
-- a super user, a campus with two paired kiosks and one student (two contacts,
-- one past call), and the two contacts' parent accounts. Reference database only.
do $$
declare
  v_super uuid := '00000000-0000-4000-8000-000000000001';
  v_campus uuid := '00000000-0000-4000-8000-000000000002';
  v_student uuid := '00000000-0000-4000-8000-000000000003';
  v_id uuid;
  i integer;
begin
  insert into auth.users (id, aud, role, email, email_confirmed_at)
  values (v_super, 'authenticated', 'authenticated', 'seed-super@example.test', now());
  insert into public.staff (id, full_name, role, is_active)
  values (v_super, 'Seed Super', 'super_user', true);

  insert into auth.users (id, aud, role, email, email_confirmed_at)
  values (v_campus, 'authenticated', 'authenticated', 'seed-campus@example.test', now());
  insert into public.staff (id, full_name, role, is_active, login_id)
  values (v_campus, 'Seed Campus', 'operator', true, 'SED01');

  for i in 1..2 loop
    v_id := ('00000000-0000-4000-8000-00000000001' || i)::uuid;
    insert into auth.users (id, aud, role, is_anonymous) values (v_id, 'authenticated', 'authenticated', true);
    insert into public.kiosks (name, auth_user_id, is_enabled, paired_at, operator_id)
    values ('Seed kiosk ' || i, v_id, true, now(), v_campus);

    v_id := ('00000000-0000-4000-8000-00000000002' || i)::uuid;
    insert into auth.users (id, aud, role, email, email_confirmed_at)
    values (v_id, 'authenticated', 'authenticated', 'seed-parent' || i || '@example.test', now());
    insert into public.parents (id, phone, email, full_name)
    values (v_id, '+91000000900' || i, 'seed-parent' || i || '@example.test', 'Seed Parent ' || i);
  end loop;

  insert into public.students (id, student_code, full_name, zone_id)
  values (v_student, 'SEED-STUDENT', 'Seed Student', v_campus);
  -- Money to spend: some tests connect a call for a student they didn't make.
  -- Recorded as an opening balance, as the real audit began, so it is not "unexplained".
  alter table public.students disable trigger students_balance_log;
  update public.students set balance = 100 where id = v_student;
  alter table public.students enable trigger students_balance_log;
  insert into public.balance_changes (student_id, student_code, old_balance, new_balance, delta, reason, via)
  values (v_student, 'SEED-STUDENT', 0, 100, 100, 'audit_start', 'reference seed');
  insert into public.student_contacts (student_id, slot, contact_name, phone)
  values (v_student, 1, 'Seed Contact 1', '+910000009001'),
         (v_student, 2, 'Seed Contact 2', '+910000009002');
  -- One real recharge (by the super user), for the tests that read recharge history.
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.recharge_student('SEED-STUDENT', 50);
  perform set_config('request.jwt.claims', '', true);

  insert into public.calls (student_id, kiosk_id, call_type, status, ended_at, livekit_room)
  select v_student, id, 'video', 'ended', now(), 'hb-' || gen_random_uuid()
    from public.kiosks order by name limit 1;
end $$;
