// Shared helpers for our LiveKit Edge Functions.
// LiveKit keys come from Supabase secrets (never from an app).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { AccessToken, RoomServiceClient } from 'npm:livekit-server-sdk@2';

export const LIVEKIT_URL = Deno.env.get('LIVEKIT_URL')!; // wss://...
const API_KEY = Deno.env.get('LIVEKIT_API_KEY')!;
const API_SECRET = Deno.env.get('LIVEKIT_API_SECRET')!;

// A pass for one person to join one room.
// canUpdateOwnMetadata: the person may set labels on themselves in the call
// (parents' phones set "video_paused" while their screen is off, 2026-12-05).
export async function joinToken(room: string, identity: string, name: string, hours = 2, canUpdateOwnMetadata = false) {
  const at = new AccessToken(API_KEY, API_SECRET, { identity, name, ttl: hours * 3600 });
  at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: false, canUpdateOwnMetadata });
  return await at.toJwt();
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
