-- Parents no longer see a student's tokens anywhere (owner, 2026-12-01).
-- 1. No more low-balance alerts to parents (phone notification, in-app banner, bell list).
-- 2. parent_home() no longer sends the balance to the parent app.
-- 3. Parents can no longer read the students table directly (it holds the balance).
--    The parent app gets names from parent_home() instead.
-- students.low_balance_alert_sent stays (recharge_student still resets it); it is simply unused now.

-- 1. The trigger only ever made parent alerts.
drop trigger if exists students_low_balance on public.students;
drop function if exists public.notify_low_balance();

-- 2. Same as before, without 'balance'.
create or replace function public.parent_home()
returns json
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_parent public.parents;
begin
  select * into v_parent from public.parents where id = auth.uid();
  if not found then
    raise exception 'Parent account not found';
  end if;

  return json_build_object(
    'parent', json_build_object('name', v_parent.full_name, 'phone', v_parent.phone,
                                'active_device_id', v_parent.active_device_id),
    'students', coalesce((
      select json_agg(json_build_object(
               'student_id', s.id, 'code', s.student_code, 'name', s.full_name,
               'is_blocked', s.is_blocked,
               'slot', c.slot, 'my_name', c.contact_name)
             order by s.full_name)
        from public.student_contacts c
        join public.students s on s.id = c.student_id and s.deleted_at is null
       where c.phone = v_parent.phone), '[]'::json),
    'unread', (select count(*) from public.notifications n
                where n.recipient = 'parent' and n.parent_id = v_parent.id
                  and n.read_at is null and n.expires_at > now())
  );
end;
$function$;

-- 3. Staff only: super users and the student's own zone.
drop policy if exists "students read" on public.students;
create policy "students read" on public.students
  for select to authenticated
  using (public.is_super_user() or zone_id = public.my_zone_id());
