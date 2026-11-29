-- Fix for 20261128045505_zone_students: the "students read" rule looks at
-- student_contacts, and the new "contacts read" rule looked at students, so
-- Postgres went round in a loop ("infinite recursion detected in policy").
-- The zone check now goes through a helper that reads students directly
-- (security definer = skips the read rules), so there is no loop.

create function public.is_my_zone_student(p_student_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.students s
                  where s.id = p_student_id and s.zone_id = public.my_zone_id());
$$;
revoke execute on function public.is_my_zone_student(uuid) from public, anon;
grant execute on function public.is_my_zone_student(uuid) to authenticated;

drop policy "contacts read" on public.student_contacts;
create policy "contacts read" on public.student_contacts for select to authenticated
  using (
    public.is_super_user()
    or phone = public.my_parent_phone()
    or public.is_my_zone_student(student_id)
  );

drop policy "calls read" on public.calls;
create policy "calls read" on public.calls for select to authenticated
  using (public.is_super_user() or public.is_my_zone_student(student_id));

drop policy "call participants read" on public.call_participants;
create policy "call participants read" on public.call_participants for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.calls c
                where c.id = call_participants.call_id and public.is_my_zone_student(c.student_id))
  );

drop policy "call charges read" on public.call_charges;
create policy "call charges read" on public.call_charges for select to authenticated
  using (
    public.is_super_user()
    or exists (select 1 from public.calls c
                where c.id = call_charges.call_id and public.is_my_zone_student(c.student_id))
  );

drop policy "kiosk sessions read" on public.kiosk_sessions;
create policy "kiosk sessions read" on public.kiosk_sessions for select to authenticated
  using (public.is_super_user() or public.is_my_zone_student(student_id));

drop policy "notifications read" on public.notifications;
create policy "notifications read" on public.notifications for select to authenticated
  using (
    public.is_super_user()
    or public.is_my_zone_student(student_id)
    or (recipient = 'parent' and parent_id = auth.uid() and expires_at > now())
  );
