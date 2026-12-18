-- Parents no longer get a student's ID at all (security audit run 2, 2026-12-16; owner chose
-- "remove it entirely" over showing the last 3 characters).
-- Why: parent phone numbers are not proven yet (WhatsApp code comes later), so someone who
-- signs up with a student contact's number would get that student's ID from parent_home(),
-- and the ID alone logs the student in at a kiosk. The parent app only showed it as text
-- ("ID ... · you are ..."); the app update of the same day drops that part of the line.
-- Only 'code' is removed; everything else is the same as 20261201150244_parents_no_balance.sql.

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
               'student_id', s.id, 'name', s.full_name,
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
