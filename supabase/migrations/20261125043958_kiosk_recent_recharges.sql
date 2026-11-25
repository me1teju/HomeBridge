-- Kiosk "History" screen, Recharges tab: the logged-in student's own recharges
-- of the last 30 days, newest first, with undone ones marked.
-- Same checks as kiosk_recent_calls: only the kiosk that holds this open
-- session can read it. Changes nothing.
create or replace function public.kiosk_recent_recharges(p_session_id uuid)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_student uuid;
begin
  select ks.student_id into v_student
    from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid() and ks.ended_at is null;
  if not found then
    raise exception 'Session ended. Please log in again.';
  end if;

  return (
    select coalesce(json_agg(x order by x.created_at desc), '[]'::json)
      from (
        select r.id as recharge_id,
               r.amount,
               r.created_at,
               (rv.id is not null) as undone
          from public.recharges r
          left join public.recharge_reversals rv on rv.recharge_id = r.id
         where r.student_id = v_student
           and r.created_at > now() - interval '30 days'
         order by r.created_at desc
         limit 100
      ) x
  );
end;
$$;
revoke execute on function public.kiosk_recent_recharges(uuid) from public, anon;
grant execute on function public.kiosk_recent_recharges(uuid) to authenticated;
