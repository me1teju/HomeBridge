-- Owner's decision (2026-11-15): the kiosk shows each contact's mobile
-- number under the name. (Before this, only names were sent to the kiosk.)
-- Only the logged-in student's own 3 contacts are sent, as before.
create or replace function public.kiosk_student_view(p_student_id uuid)
returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'student', json_build_object('code', s.student_code, 'name', s.full_name, 'balance', s.balance),
    'contacts', coalesce((
      select json_agg(json_build_object('slot', c.slot, 'name', c.contact_name, 'phone', c.phone) order by c.slot)
        from public.student_contacts c where c.student_id = s.id), '[]'::json),
    'notifications', coalesce((
      select json_agg(json_build_object('id', n.id, 'kind', n.kind, 'slot', n.contact_slot,
                                        'contact_name', c.contact_name, 'created_at', n.created_at)
                      order by n.created_at desc)
        from public.notifications n
        left join public.student_contacts c on c.student_id = n.student_id and c.slot = n.contact_slot
       where n.student_id = s.id and n.recipient = 'student' and n.expires_at > now()), '[]'::json)
  )
  from public.students s where s.id = p_student_id;
$$;
revoke execute on function public.kiosk_student_view(uuid) from public, anon, authenticated;
