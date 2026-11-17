-- Apps can't change balances (CLAUDE.md rule 4). Changes nothing: everything is rolled back.
-- Run from the repo root:  supabase db query --remote --yes -f scripts/tests/no-direct-balance-writes.sql
-- Tries direct writes to the money tables as every kind of login. Each one must be refused.
do $$
declare
  r text := '';
  v_pass int := 0;
  v_student uuid;
  v_super uuid;
  who record;
  t record;
  v_bal numeric;
begin
  insert into public.students (student_code, full_name)
  values ('ZZBAL-01', 'Balance Test') returning id into v_student;
  update public.students set balance = 100 where id = v_student;
  select id into v_super from public.staff
   where role = 'super_user' and is_active and deleted_at is null limit 1;

  for who in select * from (values
      ('logged out (anon)', 'anon', null::uuid),
      ('super user',        'authenticated', v_super),
      ('random login (kiosk/parent)', 'authenticated', gen_random_uuid())
    ) w(label, role_name, uid)
  loop
    for t in select * from (values
        ('change students.balance', format('update public.students set balance = 99999 where id = %L', v_student)),
        ('add a student with tokens', 'insert into public.students (student_code, full_name, balance) values (''ZZBAL-02'', ''x'', 500)'),
        ('insert a recharge row', format('insert into public.recharges (student_id, student_code, staff_name, amount, new_balance) values (%L, ''ZZBAL-01'', ''x'', 200, 300)', v_student)),
        ('delete call_charges', 'delete from public.call_charges'),
        ('change calls.tokens_charged', 'update public.calls set tokens_charged = 0'),
        ('call charge_due_minutes()', format('select public.charge_due_minutes(%L, now())', gen_random_uuid())),
        ('call bill_all_calls()', 'select public.bill_all_calls()')
      ) s(label, sql)
    loop
      begin
        perform set_config('role', who.role_name, true);
        perform set_config('request.jwt.claims',
          coalesce(json_build_object('sub', who.uid, 'role', who.role_name)::text, '{"role":"anon"}'), true);
        execute t.sql;
        reset role;
        r := r || format(E'\nFAIL  %s: %s was ALLOWED', who.label, t.label);
      exception when others then
        reset role;
        v_pass := v_pass + 1;
        if sqlerrm not like 'permission denied%' then  -- refused, but for another reason: show it
          r := r || format(E'\n  note: %s / %s: %s', who.label, t.label, sqlerrm);
        end if;
      end;
    end loop;
  end loop;

  select balance into v_bal from public.students where id = v_student;
  r := r || format(E'\n%s  balance still %s', case when v_bal = 100 then 'PASS' else 'FAIL' end, v_bal);
  raise exception 'TEST RESULT: % of 21 direct writes refused%', v_pass, r;
end $$;
