// push: send push messages to parents' phones through Firebase (FCM).
// Called by the database (pg_net) with { kind, id }. Each push is "claimed"
// in the database first, so the same push is never sent twice, and a
// request for something that isn't real sends nothing.
//   incoming_call → high-priority data message: the phone rings
//   call_update   → high-priority data message: stop ringing
//   participant_update → same, for one person added to a conference
//   test_call     → like incoming_call, for the parent app's setup test (8 s later)
//   notice        → normal notification (missed call only; no token alerts to parents since 2026-12-01)
//   limit_alert   → normal notification to every active SUPER USER's phone (2026-12-07): a campus
//                   reached the daily recharge alert limit, or was paused at the stop limit
// iPhones (2026-11-20): a parent whose iPhone saved a VoIP address (parent_set_voip_token)
// rings through Apple's VoIP push instead (APNs → CallKit), once the APNS_* secrets are
// set. Until then, and always for Android, everything goes through Firebase as before.
import { adminClient, isInternalCall, json } from '../_shared/livekit.ts';

type ServiceAccount = { project_id: string; client_email: string; private_key: string };

let cachedToken: { value: string; expires: number } | null = null;

// Google login for FCM, using the Firebase service account (a Supabase secret).
async function googleAccessToken(sa: ServiceAccount) {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) =>
    btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const unsigned =
    b64({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    b64({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    });
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const jwt =
    unsigned + '.' + btoa(String.fromCharCode(...sig)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Google login failed: ${JSON.stringify(body)}`);
  cachedToken = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  return cachedToken.value;
}

// forget: what to do when Firebase says the address is dead (default: a parent's address).
async function sendFcm(
  sa: ServiceAccount,
  message: Record<string, unknown>,
  forget: (token: string) => PromiseLike<unknown> = (token) =>
    adminClient().from('parents').update({ push_token: null }).eq('push_token', token),
) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await googleAccessToken(sa)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  if (!res.ok) {
    const body = await res.text();
    console.warn('FCM send failed', res.status, body);
    // The phone uninstalled the app or the address expired: forget it.
    if (res.status === 404 || /UNREGISTERED/.test(body)) {
      await forget(String(message.token));
    }
  }
  return res.ok;
}

// ---- Apple (APNs) VoIP push, for iPhones ----
// Secrets: APNS_KEY_P8_B64 (base64 of the .p8 key file), APNS_KEY_ID, APNS_TEAM_ID.
// Optional: APNS_HOST (default production; api.sandbox.push.apple.com for Xcode test builds).
type ApnsKey = { p8: string; keyId: string; teamId: string; host: string };
function apnsKey(): ApnsKey | null {
  const p8 = Deno.env.get('APNS_KEY_P8_B64');
  const keyId = Deno.env.get('APNS_KEY_ID');
  const teamId = Deno.env.get('APNS_TEAM_ID');
  if (!p8 || !keyId || !teamId) return null; // not set up yet: iPhones fall back to Firebase
  return { p8, keyId, teamId, host: Deno.env.get('APNS_HOST') ?? 'api.push.apple.com' };
}
const APNS_TOPIC = 'com.hellobheta.parent.voip'; // iPhone app ID + .voip (com.homebridge.parent was taken on Apple, 2026-11-30)

let cachedApnsJwt: { value: string; made: number } | null = null;
async function apnsJwt(k: ApnsKey) {
  // Apple wants a new one at most every 20-60 minutes.
  if (cachedApnsJwt && Date.now() - cachedApnsJwt.made < 40 * 60_000) return cachedApnsJwt.value;
  const b64url = (b: string) => btoa(b).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const unsigned =
    b64url(JSON.stringify({ alg: 'ES256', kid: k.keyId })) +
    '.' +
    b64url(JSON.stringify({ iss: k.teamId, iat: Math.floor(Date.now() / 1000) }));
  const pem = atob(k.p8).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)),
  );
  const value = unsigned + '.' + b64url(String.fromCharCode(...sig));
  cachedApnsJwt = { value, made: Date.now() };
  return value;
}

// Ring an iPhone. The app shows Apple's call screen (CallKit) the moment this arrives.
async function sendVoip(k: ApnsKey, voipToken: string, data: Record<string, string>) {
  const res = await fetch(`https://${k.host}/3/device/${voipToken}`, {
    method: 'POST',
    headers: {
      authorization: `bearer ${await apnsJwt(k)}`,
      'apns-topic': APNS_TOPIC,
      'apns-push-type': 'voip',
      'apns-priority': '10',
      'apns-expiration': '0', // now or never: a late ring is useless
    },
    body: JSON.stringify({ aps: {}, ...data }),
  });
  if (!res.ok) {
    const body = await res.text();
    console.warn('APNs send failed', res.status, body);
    // The app was removed or the address expired: forget it.
    if (res.status === 410 || /BadDeviceToken|Unregistered/.test(body)) {
      await adminClient().from('parents').update({ voip_token: null, voip_push_token: null }).eq('voip_token', voipToken);
    }
  }
  return res.ok;
}

// "Stop ringing" for an iPhone: a silent background push through Firebase, so the
// app (awake while CallKit rings) ends the call screen. Android gets no apns part.
const IOS_WAKE = {
  apns: { headers: { 'apns-priority': '5', 'apns-push-type': 'background' }, payload: { aps: { 'content-available': 1 } } },
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  // Only our own database may ask for pushes (it sends the shared secret; security audit 2026-12-05).
  if (!(await isInternalCall(req))) return json({ error: 'forbidden' }, 403);
  // The Firebase key, stored as a Supabase secret (base64 of the key's JSON).
  const b64 = Deno.env.get('FIREBASE_SERVICE_ACCOUNT_B64');
  if (!b64) return json({ ok: true, skipped: 'Firebase not set up yet' });
  const sa = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))) as ServiceAccount;

  const { kind, id } = await req.json().catch(() => ({}));
  const db = adminClient();

  try {
    if (kind === 'incoming_call') {
      const { data } = await db.rpc('claim_incoming_call_push', { p_participant_id: id });
      if (!data) return json({ ok: true, sent: 0 });
      const apns = apnsKey();
      if (apns && data.voip) {
        const ok = await sendVoip(apns, data.voip, {
          type: 'incoming_call',
          call_id: data.call_id,
          call_type: data.call_type,
          student_name: data.student_name,
        });
        return json({ ok, sent: ok ? 1 : 0, via: 'apns' });
      }
      const ok = await sendFcm(sa, {
        token: data.token,
        data: {
          type: 'incoming_call',
          call_id: data.call_id,
          call_type: data.call_type,
          student_name: data.student_name,
        },
        android: { priority: 'HIGH', ttl: '60s' },
      });
      return json({ ok, sent: ok ? 1 : 0 });
    }

    if (kind === 'call_update') {
      const { data } = await db.rpc('claim_call_end_push', { p_call_id: id });
      if (!data) return json({ ok: true, sent: 0 });
      let sent = 0;
      const ios = new Set((data.ios_tokens ?? []) as string[]);
      for (const token of data.tokens as string[]) {
        if (
          await sendFcm(sa, {
            token,
            data: { type: 'call_update', call_id: data.call_id, status: data.status },
            android: { priority: 'HIGH', ttl: '60s' },
            ...(ios.has(token) ? IOS_WAKE : {}),
          })
        )
          sent++;
      }
      return json({ ok: true, sent });
    }

    if (kind === 'participant_update') {
      // Someone added to a conference stopped ringing (answered, declined, missed).
      const { data } = await db.rpc('claim_participant_end_push', { p_participant_id: id });
      if (!data) return json({ ok: true, sent: 0 });
      const ok = await sendFcm(sa, {
        token: data.token,
        data: { type: 'call_update', call_id: data.call_id, status: data.status },
        android: { priority: 'HIGH', ttl: '60s' },
        ...(data.voip ? IOS_WAKE : {}),
      });
      return json({ ok, sent: ok ? 1 : 0 });
    }

    if (kind === 'test_call') {
      // "Get ready for calls" test: rings exactly like a real call. Waits 8 s
      // first, so the parent has time to lock the phone (the real situation).
      // The database only waits 5 s for an answer, so we answer at once and
      // send the ring in the background.
      const send = (async () => {
        await new Promise((r) => setTimeout(r, 8000));
        const { data } = await db.rpc('claim_test_call_push', { p_test_id: id });
        if (!data) return;
        const apns = apnsKey();
        if (apns && data.voip) {
          await sendVoip(apns, data.voip, {
            type: 'incoming_call',
            call_id: `test-${data.test_id}`,
            call_type: 'audio',
            student_name: 'Hello Bheta test call',
          });
          return;
        }
        await sendFcm(sa, {
          token: data.token,
          data: {
            type: 'incoming_call',
            call_id: `test-${data.test_id}`, // "test-" = the phone knows it's a test call
            call_type: 'audio',
            student_name: 'Hello Bheta test call',
          },
          android: { priority: 'HIGH', ttl: '60s' },
        });
      })().catch((e) => console.error('test call push failed', id, e));
      // deno-lint-ignore no-explicit-any
      (globalThis as any).EdgeRuntime?.waitUntil(send);
      return json({ ok: true, queued: true });
    }

    if (kind === 'notice') {
      const { data } = await db.rpc('claim_notice_push', { p_notification_id: id });
      // Only missed calls now: parents are never told about tokens (owner, 2026-12-01).
      if (!data || data.kind !== 'missed_call') return json({ ok: true, sent: 0 });
      const ok = await sendFcm(sa, {
        token: data.token,
        notification: {
          title: `Missed call from ${data.student_name}`,
          body: `${data.student_name} tried to call you from the college kiosk.`,
        },
        data: { type: data.kind },
        android: { priority: 'HIGH' },
      });
      return json({ ok, sent: ok ? 1 : 0 });
    }

    if (kind === 'limit_alert') {
      // Recharge-limit alert for super users (Super app). Tapping it opens Recharge limits.
      const { data } = await db.rpc('claim_limit_alert_push', { p_alert_id: id });
      if (!data) return json({ ok: true, sent: 0 });
      const n = (v: number) => Number(v).toLocaleString('en-IN');
      const zone = `${data.zone} · ${data.zone_name}`;
      const notification =
        data.kind === 'stopped'
          ? {
              title: `Recharges paused: ${data.zone}`,
              body: `${zone} tried to recharge above today's limit of ${n(data.limit_value)} tokens. Open the app to allow more or keep it paused.`,
            }
          : {
              title: `Recharge alert: ${data.zone}`,
              body: `${zone} has recharged ${n(data.total_today)} tokens today (alert at ${n(data.limit_value)}).`,
            };
      let sent = 0;
      for (const token of (data.tokens ?? []) as string[]) {
        if (
          await sendFcm(
            sa,
            {
              token,
              notification,
              data: { type: 'limit_alert', alert_id: String(data.alert_id) },
              android: { priority: 'HIGH' },
            },
            (t) => db.rpc('forget_staff_push_token', { p_token: t }),
          )
        )
          sent++;
      }
      return json({ ok: true, sent });
    }

    return json({ error: 'unknown kind' }, 400);
  } catch (e) {
    console.error('push failed', kind, id, e);
    return json({ error: 'failed' }, 500);
  }
});
