-- Someone sending many wrong logins can't block every campus login or all kiosk pairing
-- (security audit run 2, lead 5, 2026-12-16).
-- Before: once there were 60 wrong Campus logins (all campuses together) or 200 wrong pairing codes
-- (all kiosks together) in the window, EVERYONE was refused, even with the right PIN or code. A few
-- networks sending wrong tries could keep all campuses and all new kiosks locked out.
-- Now: those "everyone together" limits only stop networks that made 3 or more wrong tries
-- themselves. Staff and kiosks on any other network get in as normal. The limits per network
-- (Campus login 20 tries, pairing 10 wrong codes) and each campus's own lock after 5 wrong PINs
-- are unchanged. The Campus login part is in the zone-login Edge Function (same day).
-- pair_kiosk is the same as in 20261206062428_security_audit_round2.sql apart from the lines
-- marked "New (audit run 2, lead 5)".

create or replace function public.pair_kiosk(p_code text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kiosk public.kiosks;
  v_code  text := regexp_replace(coalesce(p_code, ''), '[^0-9]', '', 'g');
  v_key   text := 'pair-ip:' || coalesce(public.request_ip(), 'unknown');
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  if public.is_staff() then
    raise exception 'Staff accounts can''t be used as a kiosk';
  end if;

  -- Too many wrong codes from this network (10), or from everyone together (200)?
  -- Returned (not raised), like every limited check here.
  -- New (audit run 2, lead 5): the "everyone together" limit only stops networks that made 3 or
  -- more wrong tries themselves, so a few networks sending wrong codes can't block every kiosk.
  if not public.throttle_ok(v_key, 10, interval '10 minutes', true)
     or ((select count(*) from public.kiosk_pair_failures
           where created_at > now() - interval '10 minutes') >= 200
         and not public.throttle_ok(v_key, 3, interval '10 minutes', true)) then
    return json_build_object('ok', false,
      'error', 'Too many wrong codes. Wait 10 minutes and try again.');
  end if;

  select * into v_kiosk from public.kiosks
   where pair_code_hash = encode(extensions.digest(v_code, 'sha256'), 'hex')
     and pair_code_expires_at > now()
   for update;
  if not found then
    -- Returned (not raised), so these failure rows are saved.
    insert into public.kiosk_pair_failures (auth_uid) values (auth.uid());
    perform public.throttle_note(v_key, false);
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
-- (grants unchanged)
