-- Balance check: "latest check" = highest id (two checks in one transaction share the same
-- now(), so ordering by ran_at alone could pick the older one). Same function otherwise.
create or replace function public.super_balance_status()
returns json
language plpgsql stable security definer set search_path = '' as $$
declare
  v_last public.balance_checks;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can see the balance check.';
  end if;
  select * into v_last from public.balance_checks order by id desc limit 1;
  return json_build_object(
    'last_check', case when v_last.id is null then null else row_to_json(v_last) end,
    'unexplained_since_check', (
      select count(*) from public.balance_changes b
       where b.reason = 'unexplained' and b.created_at > coalesce(v_last.ran_at, '-infinity'::timestamptz)),
    'recent_unexplained', (
      select coalesce(json_agg(r order by r.created_at desc), '[]'::json) from (
        select b.id, b.student_id, b.student_code, b.old_balance, b.new_balance, b.delta, b.via, b.created_at
          from public.balance_changes b
         where b.reason = 'unexplained'
         order by b.created_at desc limit 20) r)
  );
end;
$$;
