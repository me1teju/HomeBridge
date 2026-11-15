-- =====================================================================
-- One kiosk at a time per student (owner's decision, 2026-11-15)
--  • Logging in at a kiosk ends that student's open session on any OTHER
--    kiosk ("newest login wins", same rule as parents' phones).
--  • The other kiosk finds out at its next refresh and shows a clear message.
--  • (Staff can still be logged in on many devices; nothing changes there.)
-- =====================================================================

alter table public.kiosk_sessions drop constraint kiosk_sessions_end_reason_check;
alter table public.kiosk_sessions add constraint kiosk_sessions_end_reason_check
  check (end_reason in ('logout', 'timeout', 'new_login', 'blocked', 'other_kiosk'));

-- At most ONE open session per student, enforced by the database itself.
create unique index kiosk_sessions_one_open_per_student
  on public.kiosk_sessions (student_id) where ended_at is null;


create or replace function public.kiosk_student_login(p_student_code text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk   public.kiosks;
  v_student public.students;
  v_session uuid;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    raise exception 'This phone is not a registered kiosk';
  end if;
  if not v_kiosk.is_enabled then
    raise exception 'This kiosk is switched off. Please see the operator.';
  end if;

  select * into v_student from public.students
   where student_code = upper(regexp_replace(coalesce(p_student_code, ''), '\s', '', 'g'))
     and deleted_at is null
   for update;  -- two kiosks logging in the same ID at the same moment wait for each other
  if not found then
    raise exception 'ID not found. Check the number on your ID card.';
  end if;
  if v_student.is_blocked then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  -- Only one student at a time on THIS kiosk.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'new_login'
   where kiosk_id = v_kiosk.id and ended_at is null;

  -- Only one kiosk at a time for THIS student: end the session elsewhere.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'other_kiosk'
   where student_id = v_student.id and ended_at is null;

  insert into public.kiosk_sessions (kiosk_id, student_id)
  values (v_kiosk.id, v_student.id)
  returning id into v_session;

  update public.kiosks set last_seen_at = now() where id = v_kiosk.id;

  return json_build_object('session_id', v_session) :: jsonb
         || public.kiosk_student_view(v_student.id) :: jsonb;
end;
$$;


-- Refresh: now says WHY a session ended, so the kiosk can explain it.
create or replace function public.kiosk_session_view(p_session_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_session public.kiosk_sessions;
  v_student public.students;
begin
  select ks.* into v_session from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid();
  if not found then
    raise exception 'Session ended. Please log in again.';
  end if;

  if v_session.ended_at is not null then
    if v_session.end_reason = 'other_kiosk' then
      raise exception 'Session ended: your ID was just used to log in at another kiosk.';
    elsif v_session.end_reason = 'blocked' then
      raise exception 'This ID is blocked. Please see the operator.';
    else
      raise exception 'Session ended. Please log in again.';
    end if;
  end if;

  select * into v_student from public.students where id = v_session.student_id;
  if v_student.deleted_at is not null or v_student.is_blocked then
    update public.kiosk_sessions set ended_at = now(), end_reason = 'blocked' where id = p_session_id;
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  update public.kiosks set last_seen_at = now() where id = v_session.kiosk_id;
  return public.kiosk_student_view(v_student.id);
end;
$$;
