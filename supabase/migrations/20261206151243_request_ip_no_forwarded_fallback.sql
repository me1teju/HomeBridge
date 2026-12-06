-- Security audit run 1 (2026-12-06), finding "throttle client IP X-Forwarded-For fallback".
-- request_ip() used the first X-Forwarded-For entry when Cloudflare's cf-connecting-ip header was
-- missing. A caller can write anything into X-Forwarded-For, so if a request ever arrived without
-- cf-connecting-ip, they could pick a new "network" for every try and skip the per-network limits.
-- Now only cf-connecting-ip counts (Cloudflare sets it and replaces any value a caller sends; tested
-- 2026-12-05). Without it the result is null, and the callers (check_lookup_limit, pair_kiosk) then
-- use one shared 'unknown' bucket: the limits fail safe instead of open.
-- Same change in the Edge Functions' clientIp() (supabase/functions/_shared/livekit.ts).

create or replace function public.request_ip() returns text
language sql stable set search_path = '' as $$
  select nullif((current_setting('request.headers', true)::json) ->> 'cf-connecting-ip', '');
$$;
