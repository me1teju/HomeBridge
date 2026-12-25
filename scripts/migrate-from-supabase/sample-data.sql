-- Realistic data for testing the data move, made with Supabase's own functions
-- in the reference copy (build-reference-db.sh). Never run against a real server.
do $$
declare
  v_super  uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  v_zone   uuid := 'aaaaaaaa-0000-4000-8000-000000000002';
  v_anon   uuid := 'aaaaaaaa-0000-4000-8000-000000000003';
  v_parent uuid := 'aaaaaaaa-0000-4000-8000-000000000004';
  v_kiosk  uuid;
  v_code   text;
  v_res    jsonb;
  v_student uuid;
  v_roll   text;
  v_session uuid;
  v_call   json;
  v_recharge bigint;
  as_super text := json_build_object('sub', v_super, 'role', 'authenticated', 'aal', 'aal2')::text;
  as_zone  text := json_build_object('sub', v_zone, 'role', 'authenticated')::text;
  as_kiosk text := json_build_object('sub', v_anon, 'role', 'authenticated')::text;
  as_parent text := json_build_object('sub', v_parent, 'role', 'authenticated')::text;
begin
  insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at)
  values (v_super, 'authenticated', 'authenticated', 'move-super@example.test',
          extensions.crypt('super old password 1', extensions.gen_salt('bf', 10)), now()),
         (v_zone, 'authenticated', 'authenticated', 'zone-' || v_zone || '@zones.homebridge.invalid',
          extensions.crypt(gen_random_uuid()::text, extensions.gen_salt('bf', 10)), now()),
         (v_parent, 'authenticated', 'authenticated', 'move-parent@example.test',
          extensions.crypt('parent old password 1', extensions.gen_salt('bf', 10)), now());
  insert into auth.users (id, aud, role, is_anonymous) values (v_anon, 'authenticated', 'authenticated', true);
  -- Someone who started signing up and never confirmed: not worth moving.
  insert into auth.users (id, aud, role, email)
  values (gen_random_uuid(), 'authenticated', 'authenticated', 'abandoned@example.test');
  insert into public.staff (id, full_name, role, is_active) values (v_super, 'Move Super', 'super_user', true);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', as_super, true);
  perform public.super_create_zone(v_zone, 'MOV01', 'Move Campus', '482913');
  v_kiosk := public.create_kiosk('Move kiosk', 'Hall', v_zone);
  v_code := public.create_kiosk_pair_code(v_kiosk);
  perform public.super_set_contact_fee(true, 50);
  perform public.super_set_push_token('super-phone-token-1234567890');

  perform set_config('request.jwt.claims', as_kiosk, true);
  if not (public.pair_kiosk(v_code)::jsonb ->> 'ok')::boolean then raise exception 'pairing failed'; end if;

  perform set_config('request.jwt.claims', as_zone, true);
  v_res := public.add_student_with_card('Move Student', 'A1B2C3D4',
             '[{"name":"Amma","phone":"9876500001"}]'::jsonb, null, 200);
  if not (v_res ->> 'ok')::boolean then raise exception 'student: %', v_res; end if;
  v_student := (v_res ->> 'student_id')::uuid;
  v_roll := v_res ->> 'student_code';

  -- A second recharge, then undone; a new contact that costs the fee.
  v_res := public.campus_recharge_by_card(v_student, 'A1B2C3D4', 50)::jsonb;
  reset role;
  select max(id) into v_recharge from public.recharges where student_id = v_student;
  perform set_config('role', 'authenticated', true);
  perform public.revert_recharge(v_recharge, 'test undo');
  perform public.set_student_contact(v_student, 2::smallint, 'Nanna', '9876500002', 50);

  perform set_config('request.jwt.claims', as_parent, true);
  perform public.register_parent('9876500001', 'Amma');
  perform public.parent_set_push_token('parent-phone-token-1234567890');
  perform public.parent_call_me(v_student);

  -- A call: 90 seconds of video is two started minutes, 5 tokens.
  perform set_config('request.jwt.claims', as_kiosk, true);
  v_session := (public.kiosk_student_login(v_roll)::jsonb ->> 'session_id')::uuid;
  v_call := public.kiosk_start_call(v_session, 1, 'video');
  reset role;
  perform public.call_parent_joined(v_call ->> 'room', 1);
  update public.calls set connected_at = now() - interval '90 seconds' where id = (v_call ->> 'call_id')::uuid;
  update public.call_participants set joined_at = now() - interval '90 seconds',
         meter_started_at = now() - interval '90 seconds' where call_id = (v_call ->> 'call_id')::uuid;
  perform public.charge_due_minutes((v_call ->> 'call_id')::uuid, now());
  perform set_config('role', 'authenticated', true);
  perform public.kiosk_end_call((v_call ->> 'call_id')::uuid, 'hung_up');
  -- The student stays logged in: the move must close this session.
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;
