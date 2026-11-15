-- =====================================================================
-- Phase 4: kiosk access (owner's decisions, 2026-11-15)
--
-- 1. Pairing: a super user creates an 8-digit pairing code for a kiosk
--    (valid 10 minutes, single use). The kiosk phone signs in
--    anonymously (Supabase "anonymous sign-ins") and sends the code.
--    From then on that phone's login IS the kiosk (kiosks.auth_user_id).
-- 2. Student login: ID only, and only on a paired, switched-on kiosk.
--    Blocked or deleted IDs can't log in. Each login is a row in
--    kiosk_sessions (who, which kiosk, when, how it ended).
-- 3. Everything the kiosk shows comes from these functions. The kiosk
--    can't read any table directly (it isn't staff or a parent).
-- =====================================================================


-- ---------------------------------------------------------------------
-- Pairing code (stored only as a hash, like a password)
-- ---------------------------------------------------------------------
alter table public.kiosks
  add column pair_code_hash       text,
  add column pair_code_expires_at timestamptz,
  add column paired_at            timestamptz;
-- pair_code_hash stays hidden; staff may see when it expires and when it was paired.
grant select (pair_code_expires_at, paired_at) on public.kiosks to authenticated;

-- Wrong pairing codes are counted, so nobody can try millions of codes.
create table public.kiosk_pair_failures (
  id         bigint generated always as identity primary key,
  auth_uid   uuid,
  created_at timestamptz not null default now()
);
revoke all on public.kiosk_pair_failures from anon;
revoke insert, update, delete, truncate on public.kiosk_pair_failures from authenticated;
alter table public.kiosk_pair_failures enable row level security;
create policy "pair failures read" on public.kiosk_pair_failures for select to authenticated
  using (public.is_super_user());


-- Super user: make a new pairing code for a kiosk. Returns the code (shown once).
create function public.create_kiosk_pair_code(p_kiosk_id uuid)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_code text;
begin
  if not public.is_super_user() then
    raise exception 'Only super users can pair kiosks';
  end if;
  -- 8 random digits from a secure random source
  v_code := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 100000000)::text, 8, '0');

  update public.kiosks
     set pair_code_hash = encode(extensions.digest(v_code, 'sha256'), 'hex'),
         pair_code_expires_at = now() + interval '10 minutes'
   where id = p_kiosk_id;
  if not found then
    raise exception 'Kiosk not found';
  end if;
  return v_code;
end;
$$;


-- Kiosk phone: register this phone using the code. Returns the kiosk's name.
create function public.pair_kiosk(p_code text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk public.kiosks;
  v_code  text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if public.is_staff() then
    raise exception 'Staff accounts can''t be used as a kiosk';
  end if;

  -- Too many wrong codes lately (from anyone)? Then wait.
  if (select count(*) from public.kiosk_pair_failures
      where created_at > now() - interval '10 minutes') >= 20 then
    return json_build_object('ok', false,
      'error', 'Too many wrong codes. Wait 10 minutes and try again.');
  end if;

  select * into v_kiosk from public.kiosks
   where pair_code_hash = encode(extensions.digest(v_code, 'sha256'), 'hex')
     and pair_code_expires_at > now()
   for update;
  if not found then
    -- Returned (not raised), so this failure row is saved.
    insert into public.kiosk_pair_failures (auth_uid) values (auth.uid());
    return json_build_object('ok', false,
      'error', 'Wrong or expired code. Ask a super user for a new one.');
  end if;

  if not v_kiosk.is_enabled then
    return json_build_object('ok', false, 'error', 'This kiosk is switched off.');
  end if;

  -- One phone = one kiosk: free this phone from any other kiosk first.
  update public.kiosks set auth_user_id = null where auth_user_id = auth.uid();
  update public.kiosks
     set auth_user_id = auth.uid(),
         paired_at = now(),
         last_seen_at = now(),
         pair_code_hash = null,
         pair_code_expires_at = null
   where id = v_kiosk.id;

  return json_build_object('ok', true, 'kiosk_id', v_kiosk.id, 'kiosk_name', v_kiosk.name);
end;
$$;


-- Which kiosk is this phone? (null if not paired)
create function public.my_kiosk_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.kiosks where auth_user_id = auth.uid();
$$;


-- Kiosk phone, at start-up and every few minutes: "who am I, am I switched on?"
-- Also records that the kiosk is online (last_seen_at) and its app version.
create function public.kiosk_status(p_app_version text default null)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_kiosk public.kiosks;
begin
  select * into v_kiosk from public.kiosks where auth_user_id = auth.uid();
  if not found then
    return json_build_object('paired', false);
  end if;
  update public.kiosks
     set last_seen_at = now(),
         app_version = coalesce(nullif(trim(p_app_version), ''), app_version)
   where id = v_kiosk.id;
  return json_build_object('paired', true, 'kiosk_id', v_kiosk.id,
                           'kiosk_name', v_kiosk.name, 'enabled', v_kiosk.is_enabled);
end;
$$;


-- ---------------------------------------------------------------------
-- Student sessions at a kiosk
-- ---------------------------------------------------------------------
create table public.kiosk_sessions (
  id          uuid primary key default gen_random_uuid(),
  kiosk_id    uuid not null references public.kiosks (id),
  student_id  uuid not null references public.students (id),
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  end_reason  text check (end_reason in ('logout', 'timeout', 'new_login', 'blocked'))
);
create index kiosk_sessions_kiosk on public.kiosk_sessions (kiosk_id, started_at desc);
create index kiosk_sessions_student on public.kiosk_sessions (student_id, started_at desc);
revoke all on public.kiosk_sessions from anon;
revoke insert, update, delete, truncate on public.kiosk_sessions from authenticated;
alter table public.kiosk_sessions enable row level security;
create policy "kiosk sessions read" on public.kiosk_sessions for select to authenticated
  using (public.is_admin());


-- Everything the kiosk screen shows for one student (used after login and to refresh).
-- Contact phone numbers are NOT sent to the kiosk: only names.
create function public.kiosk_student_view(p_student_id uuid)
returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'student', json_build_object('code', s.student_code, 'name', s.full_name, 'balance', s.balance),
    'contacts', coalesce((
      select json_agg(json_build_object('slot', c.slot, 'name', c.contact_name) order by c.slot)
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


-- Student types their ID at the kiosk.
create function public.kiosk_student_login(p_student_code text)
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
     and deleted_at is null;
  if not found then
    raise exception 'ID not found. Check the number on your ID card.';
  end if;
  if v_student.is_blocked then
    raise exception 'This ID is blocked. Please see the operator.';
  end if;

  -- Only one student at a time on a kiosk.
  update public.kiosk_sessions
     set ended_at = now(), end_reason = 'new_login'
   where kiosk_id = v_kiosk.id and ended_at is null;

  insert into public.kiosk_sessions (kiosk_id, student_id)
  values (v_kiosk.id, v_student.id)
  returning id into v_session;

  update public.kiosks set last_seen_at = now() where id = v_kiosk.id;

  return json_build_object('session_id', v_session) :: jsonb
         || public.kiosk_student_view(v_student.id) :: jsonb;
end;
$$;


-- Refresh the screen (balance, contacts, notifications) during a session.
-- Ends the session if the student was blocked or deleted meanwhile.
create function public.kiosk_session_view(p_session_id uuid)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_session public.kiosk_sessions;
  v_student public.students;
begin
  select ks.* into v_session from public.kiosk_sessions ks
    join public.kiosks k on k.id = ks.kiosk_id
   where ks.id = p_session_id and k.auth_user_id = auth.uid() and ks.ended_at is null;
  if not found then
    raise exception 'Session ended. Please log in again.';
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


-- Log out (button or 2-minute timeout).
create function public.kiosk_student_logout(p_session_id uuid, p_reason text default 'logout')
returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.kiosk_sessions ks
     set ended_at = now(),
         end_reason = case when p_reason = 'timeout' then 'timeout' else 'logout' end
    from public.kiosks k
   where ks.id = p_session_id and k.id = ks.kiosk_id
     and k.auth_user_id = auth.uid() and ks.ended_at is null;
end;
$$;


-- Who may call what
revoke execute on function public.create_kiosk_pair_code(uuid) from public, anon;
revoke execute on function public.pair_kiosk(text) from public, anon;
revoke execute on function public.my_kiosk_id() from public, anon;
revoke execute on function public.kiosk_status(text) from public, anon;
revoke execute on function public.kiosk_student_login(text) from public, anon;
revoke execute on function public.kiosk_session_view(uuid) from public, anon;
revoke execute on function public.kiosk_student_logout(uuid, text) from public, anon;
grant execute on function public.create_kiosk_pair_code(uuid) to authenticated;
grant execute on function public.pair_kiosk(text) to authenticated;
grant execute on function public.my_kiosk_id() to authenticated;
grant execute on function public.kiosk_status(text) to authenticated;
grant execute on function public.kiosk_student_login(text) to authenticated;
grant execute on function public.kiosk_session_view(uuid) to authenticated;
grant execute on function public.kiosk_student_logout(uuid, text) to authenticated;
