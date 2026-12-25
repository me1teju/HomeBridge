// Shared helpers for our LiveKit Edge Functions.
// LiveKit keys come from Supabase secrets (never from an app).
// Exact versions (security audit 2026-12-05): a deploy never pulls in a newer, untested release.
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { AccessToken, RoomServiceClient } from 'npm:livekit-server-sdk@2.20.1';

export const LIVEKIT_URL = Deno.env.get('LIVEKIT_URL')!; // wss://...
const API_KEY = Deno.env.get('LIVEKIT_API_KEY')!;
const API_SECRET = Deno.env.get('LIVEKIT_API_SECRET')!;

// A pass for one person to join one room.
// canUpdateOwnMetadata: the person may set labels on themselves in the call
// (parents' phones set "video_paused" while their screen is off, 2026-12-05).
export async function joinToken(room: string, identity: string, name: string, hours = 2, canUpdateOwnMetadata = false) {
  const at = new AccessToken(API_KEY, API_SECRET, { identity, name, ttl: Math.round(hours * 3600) });
  at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: false, canUpdateOwnMetadata });
  return await at.toJwt();
}

// Throw one person out of a room (e.g. a family member who declined or hung up and
// came back with an old room pass, 2026-12-06). "Not found" is fine: already gone.
export async function removeParticipant(room: string, identity: string) {
  const host = LIVEKIT_URL.replace(/^wss:/, 'https:');
  const svc = new RoomServiceClient(host, API_KEY, API_SECRET);
  try {
    await svc.removeParticipant(room, identity);
  } catch (e) {
    if (!/not.?found/i.test(String(e))) throw e;
  }
}

// Is the kiosk really in this call's room? Asks LiveKit itself, for up to about 10
// seconds, because the kiosk may still be connecting. Says no only when LiveKit says
// so: if LiveKit can't be asked, the answer is yes, so this never blocks a real call.
export async function kioskInRoom(room: string, seconds = 10) {
  const host = LIVEKIT_URL.replace(/^wss:/, 'https:');
  const svc = new RoomServiceClient(host, API_KEY, API_SECRET);
  for (let waited = 0; ; waited++) {
    try {
      const people = await svc.listParticipants(room);
      if (people.some((p) => p.identity === 'kiosk')) return true;
    } catch (e) {
      // "not_found": no room yet, so nobody is in it.
      if ((e as { code?: string }).code !== 'not_found') {
        console.warn('could not look in the room', room, e);
        return true;
      }
    }
    if (waited >= seconds) return false;
    await new Promise((done) => setTimeout(done, 1000));
  }
}

// Shut a room (everyone in it is disconnected). "Not found" is fine: already gone.
export async function deleteRoom(room: string) {
  const host = LIVEKIT_URL.replace(/^wss:/, 'https:');
  const svc = new RoomServiceClient(host, API_KEY, API_SECRET);
  try {
    await svc.deleteRoom(room);
  } catch (e) {
    if (!/not.?found/i.test(String(e))) throw e;
  }
}

export { API_KEY, API_SECRET };

// Database access as the server itself (bypasses the read rules; server code only).
export function adminClient() {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key =
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
    (JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>).default;
  return createClient(url, key, { auth: { persistSession: false } });
}

// Database access AS THE CALLER (their login decides what they may do).
export function callerClient(req: Request) {
  const url = Deno.env.get('SUPABASE_URL')!;
  const apikey =
    req.headers.get('apikey') ??
    Deno.env.get('SUPABASE_ANON_KEY') ??
    (JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>).default;
  return createClient(url, apikey!, {
    auth: { persistSession: false },
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  });
}

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

// The caller's network address. Cloudflare sets cf-connecting-ip and replaces any
// value a caller sends (tested 2026-12-05), so it can't be faked. X-Forwarded-For is
// NOT used as a fallback (security audit 2026-12-06): a caller can write anything
// there. Without cf-connecting-ip every request shares the 'unknown' bucket, so the
// limits fail safe instead of open.
export function clientIp(req: Request) {
  return req.headers.get('cf-connecting-ip') || 'unknown';
}

// A database error for the app: our own plain-English messages (raise exception,
// code P0001) are shown as they are; anything else (a bad id, a Postgres detail)
// becomes a general message and is only logged here.
export function dbErrorMessage(error: { code?: string; message: string }, where: string) {
  if (error.code === 'P0001') return error.message;
  console.error(where, error);
  return 'Something went wrong. Please try again.';
}

// push and close-rooms may only be called by our own database: it sends the
// shared secret from Vault (internal_fn_secret). Read once, then kept.
let internalSecret: string | null = null;
export async function isInternalCall(req: Request) {
  const sent = req.headers.get('x-internal-secret');
  if (!sent) return false;
  if (!internalSecret) {
    const { data } = await adminClient().rpc('internal_fn_secret');
    internalSecret = typeof data === 'string' && data.length >= 32 ? data : null;
  }
  return internalSecret !== null && sent === internalSecret;
}
