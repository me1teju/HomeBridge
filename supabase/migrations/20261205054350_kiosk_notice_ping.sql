-- "Call me" reaches a logged-in kiosk at once (owner, 2026-12-05).
--
-- Until now the kiosk only looked for new messages every 15 seconds, so a
-- parent's "Call me" could take up to 15 s to show. Now, when a message for a
-- student is saved, the server sends a tiny Realtime "ping" to every kiosk where
-- that student is logged in right now. The kiosk then fetches its messages
-- straight away (kiosk_session_view) and shows a banner. The 15-second check
-- stays as a backup.
--
-- The ping carries no data (empty payload): the channel name is the login's
-- random session id ("kiosk-session-<uuid>"), and anyone who somehow knew it
-- would only learn "something changed", never what. The kiosk still reads its
-- messages only through kiosk_session_view, with all its checks.
-- A failed ping never blocks the message itself.

create or replace function public.ping_kiosk_on_student_notice()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_session uuid;
begin
  if new.recipient <> 'student' then
    return new;
  end if;
  for v_session in
    select s.id from public.kiosk_sessions s
     where s.student_id = new.student_id and s.ended_at is null
  loop
    begin
      perform realtime.send('{}'::jsonb, 'notice', 'kiosk-session-' || v_session::text, false);
    exception when others then
      null;  -- Realtime unavailable: the kiosk's 15-second check still finds it
    end;
  end loop;
  return new;
end;
$$;
revoke execute on function public.ping_kiosk_on_student_notice() from public, anon, authenticated;

drop trigger if exists notifications_ping_kiosk on public.notifications;
create trigger notifications_ping_kiosk after insert on public.notifications
  for each row execute function public.ping_kiosk_on_student_notice();
