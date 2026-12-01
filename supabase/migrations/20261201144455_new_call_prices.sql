-- New call prices (owner, 2026-12-01): video 2 -> 2.5 tokens a minute, audio 1.5 -> 2.
-- call_rate() is the only place the prices live: per-minute charging (charge_due_minutes),
-- the start-of-call check (kiosk_start_call), the kiosk's live meter (kiosk_call_status) and
-- conference calls (each family member's own meter) all ask it. Past calls keep what they cost
-- (call_charges / calls.tokens_charged store the amounts). Balances are numeric(10,1), so .5 fits.
-- The kiosk home screen shows the prices too: apps/kiosk/src/app/home.tsx (change both together).
create or replace function public.call_rate(p_call_type text)
returns numeric
language sql
immutable
set search_path = ''
as $function$
  select case p_call_type when 'video' then 2.5 when 'audio' then 2.0 end::numeric(10,1);
$function$;
