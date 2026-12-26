import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';
import { router, useLocalSearchParams } from 'expo-router';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import CallMedia from '@/components/CallMedia';
import { useSession } from '@/lib/session';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';

// The call screen. The SERVER decides everything about money:
// it starts the clock when the family member joins, charges each minute,
// and ends the call when the balance runs out. This screen only shows it.

const LOW_BALANCE = 20; // spec: warn at 20 tokens
const RING_SECONDS = 45; // must match bill_all_calls(): missed after 45 seconds of ringing
const MAX_FAMILY_IN_CALL = 3; // must match c_max_parents in kiosk_add_to_call(): student + 3 = 4 people
const POLL_MS = 2000;

type Started = {
  call_id: string;
  room: string;
  call_type: 'audio' | 'video';
  contact_name: string;
  slot: number;
  livekit_url: string;
  token: string;
};

type Status = {
  status: 'ringing' | 'connected' | 'ended' | 'missed' | 'failed';
  end_reason: string | null;
  ended_by: string | null; // name of the person who hung up / declined
  server_now: string;
  connected_at: string | null;
  ended_at: string | null;
  minutes_charged: number;
  tokens_charged: number;
  rate: number; // tokens a minute right now (base_rate × family members in the call)
  base_rate?: number; // tokens a minute for one family member
  balance: number;
  paid_until: string | null;
  can_pay_next_minute: boolean;
  participants: Participant[];
};

// Everyone invited to this call (conference: more than one).
type Participant = {
  slot: number;
  name: string;
  state: 'ringing' | 'in_call' | 'left' | 'missed' | 'declined';
  // Ringing, but their phone is already on another call (phone or WhatsApp):
  // it rings quietly there. Sent by the server since 2026-11-24.
  on_other_call?: boolean;
  invited_at: string;
};
const STATE_TEXT: Record<Participant['state'], string> = {
  ringing: 'ringing…',
  in_call: 'in call',
  left: 'left',
  missed: 'no answer',
  declined: 'busy',
};

function tokens(n: number) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}
function clock(secs: number) {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Tell the server a call is over, and keep trying until it knows: on weak Wi-Fi a
// request can fail, or never come back. supabase-js doesn't throw, it returns { error }.
// This isn't tied to the call screen, so it carries on after the student has left it.
// (Ending a call that is already over does nothing on the server.)
type EndReason = 'hung_up' | 'no_answer' | 'no_balance';
const END_TRY_MS = 10000; // give up on one request after this long
const END_MAX_PAUSE_MS = 30000; // pauses between tries: 1, 2, 4, 8, 16, then 30 seconds

async function endCallOnServer(callId: string, reason: EndReason) {
  async function ask(fn: string, args: object) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), END_TRY_MS);
    try {
      return await supabase.rpc(fn, args).abortSignal(stop.signal);
    } finally {
      clearTimeout(timer);
    }
  }
  for (let pause = 1000; ; pause = Math.min(pause * 2, END_MAX_PAUSE_MS)) {
    try {
      const { error } = await ask('kiosk_end_call', { p_call_id: callId, p_reason: reason });
      if (!error) return;
      // The request failed, but the call may be over all the same.
      const { data } = await ask('kiosk_call_status', { p_call_id: callId });
      if (data && !['ringing', 'connected'].includes((data as Status).status)) return;
    } catch {
      // Treat like any failed try.
    }
    await new Promise((done) => setTimeout(done, pause));
  }
}

// True while a call screen is open. A second call screen (e.g. from a double tap)
// must not start a second call: it just goes back (pitch test P10).
let callScreenOpen = false;

// Back to the contacts screen (also works after a page refresh, when there is no "back").
function goHome() {
  if (router.canGoBack()) router.back();
  else router.replace('/home');
}

// What the student sees after the call. {name} = who hung up or declined.
const END_TEXT: Record<string, string> = {
  hung_up: 'Call ended',
  parent_left: '{name} ended the call',
  no_answer: 'No answer',
  declined: '{name} is busy right now',
  no_balance: 'Call ended: no tokens left',
  session_ended: 'Call ended: you were logged out',
  replaced: 'Call ended',
  room_finished: 'Call ended',
};
// Endings the student caused (they know why): leave the end screen at once.
const STUDENT_ENDED = ['hung_up', 'replaced', 'room_finished'];
const END_MESSAGE_MS = 4000; // how long other end messages stay on screen

export default function CallScreen() {
  const params = useLocalSearchParams<{ slot: string; kind: string }>();
  const slot = Number(params.slot);
  const type = params.kind === 'video' || params.kind === 'audio' ? params.kind : null;
  const { session, setInCall, refresh } = useSession();
  const [call, setCall] = useState<Started | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const offset = useRef(0); // server clock minus this phone's clock
  const startedAt = useRef(Date.now());
  const ending = useRef(false);
  // Conference: the "Add person" list.
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState<number | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  // Tap the picture to slide the buttons away (to see the video better); tap again to bring them back.
  const [showControls, setShowControls] = useState(true);
  const [topBarHeight, setTopBarHeight] = useState(0); // the small self picture stays below it
  // Ringing tone while the call rings, like a normal phone call.
  const ringTone = useAudioPlayer(require('../../assets/sounds/ringback.wav'));
  // Set the moment this kiosk ends the call, without waiting for the server to confirm it.
  const [endedHere, setEndedHere] = useState<EndReason | 'disconnected' | null>(null);

  const serverEnded = status ? !['ringing', 'connected'].includes(status.status) : false;
  const over = serverEnded || endedHere !== null;
  // The server's reason once it has one; until then, ours.
  const endReason = serverEnded ? status!.end_reason : endedHere;

  // Android's Back button does nothing while a call is running: only the red End
  // button ends a call. (Still works on "Starting the call…", so nobody gets stuck.)
  const inCall = useRef(false);
  inCall.current = !!call && !over && !error;
  useEffect(() => {
    // Blocked only while a call is really running; once it is ending, Back leaves (P10).
    const sub = BackHandler.addEventListener('hardwareBackPress', () => inCall.current && !ending.current);
    return () => sub.remove();
  }, []);

  // Keep the screen on while this call screen is open (ringing and talking): it
  // used to go to sleep mid-call (owner, 2026-12-05). Same as the parent app.
  useEffect(() => {
    activateKeepAwakeAsync('homebridge-call').catch(() => {});
    return () => {
      deactivateKeepAwake('homebridge-call').catch(() => {});
    };
  }, []);

  // 1. Start the call (the server checks tokens, contact, kiosk, session).
  useEffect(() => {
    if (!session) return;
    if (!type || ![1, 2, 3, 4, 5].includes(slot)) {
      // Opened without a contact (e.g. the app reopened this screen by itself): go to contacts.
      router.replace('/home');
      return;
    }
    if (callScreenOpen) {
      // Another call screen is already open (double tap): leave this one, start nothing.
      goHome();
      return;
    }
    callScreenOpen = true;
    setInCall(true);
    let left = false; // the student left this screen before the reply came
    (async () => {
      const { data, error } = await supabase.functions.invoke('start-call', {
        body: { session_id: session.id, slot, call_type: type },
      });
      if (error) {
        // The server's own message (e.g. "Not enough tokens…") is inside the response.
        let msg = 'Could not start the call. Please try again.';
        try {
          const body = await (error as { context?: Response }).context?.json();
          if (body?.error) msg = body.error;
        } catch {}
        setError(msg);
        return;
      }
      if (left) {
        // Nobody is here to talk: end it, so the family's phone stops ringing.
        endCallOnServer((data as Started).call_id, 'hung_up');
        return;
      }
      startedAt.current = Date.now();
      setCall(data as Started);
    })();
    return () => {
      left = true;
      callScreenOpen = false;
      setInCall(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The call couldn't start, so nothing is running: the 2-minute idle logout must count
  // again, or the next person could use this student's login.
  useEffect(() => {
    if (error) setInCall(false);
  }, [error, setInCall]);

  // 2. Ask the server how the call is going, every 2 seconds.
  const poll = useCallback(async () => {
    if (!call) return;
    const { data, error } = await supabase.rpc('kiosk_call_status', { p_call_id: call.call_id });
    if (error || !data) return; // try again next time
    offset.current = new Date(data.server_now).getTime() - Date.now();
    setStatus(data as Status);
  }, [call]);

  useEffect(() => {
    if (!call || over) return;
    poll();
    const p = setInterval(poll, POLL_MS);
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => {
      clearInterval(p);
      clearInterval(t);
    };
  }, [call, over, poll]);

  // Leaves the live view at once (camera and microphone off), then tells the server.
  const hangUp = useCallback(
    async (reason: EndReason = 'hung_up', shown: EndReason | 'disconnected' = reason) => {
      if (!call || ending.current) return;
      ending.current = true;
      setEndedHere(shown);
      await endCallOnServer(call.call_id, reason);
      await poll();
      refresh(); // update the balance on the home screen
    },
    [call, poll, refresh],
  );

  // Family members whose connection was lost during the call (P6). If the call
  // then ends because they never came back ("parent_left" after the server's
  // grace time), the end screen says so instead of "<name> ended the call".
  const lost = useRef<{ names: string[]; at: number }>({ names: [], at: 0 });
  const onLostChange = useCallback((names: string[]) => {
    if (names.length) lost.current = { names, at: Date.now() };
  }, []);

  // The red End button. If the call is already ending (or never started), it
  // simply leaves the screen, so the student can never be stuck on it (P10).
  const pressEnd = useCallback(() => {
    if (!call || ending.current) {
      goHome();
      return;
    }
    hangUp('hung_up');
  }, [call, hangUp]);

  // Conference: ring one more of the student's contacts. Only the kiosk can do
  // this (the server checks it's this kiosk's call and the student's own contact).
  async function addPerson(addSlot: number) {
    if (!call) return;
    setAdding(addSlot);
    setAddError(null);
    const { error } = await supabase.functions.invoke('add-to-call', {
      body: { call_id: call.call_id, slot: addSlot },
    });
    setAdding(null);
    if (error) {
      let msg = 'Could not add this person. Please try again.';
      try {
        const body = await (error as { context?: Response }).context?.json();
        if (body?.error) msg = body.error;
      } catch {}
      return setAddError(msg);
    }
    setPicking(false);
    poll();
  }

  // Play the ringing tone until someone answers or the call ends.
  const ringing = !!call && !error && !over && status?.status !== 'connected';
  // The call (LiveKit) takes over the phone's sound when it starts. By default
  // the ringtone player then pauses itself, so tell it to play alongside the
  // call instead ('mixWithOthers'), and also when the phone is on silent.
  useEffect(() => {
    setAudioModeAsync({ interruptionMode: 'mixWithOthers', playsInSilentMode: true }).catch(() => {});
  }, []);
  useEffect(() => {
    try {
      if (ringing) {
        ringTone.loop = true;
        ringTone.volume = 1;
        ringTone.seekTo(0);
        ringTone.play();
      } else {
        ringTone.pause();
      }
    } catch {}
  }, [ringing, ringTone]);

  // 3. Hang up by ourselves: nobody answered, or the paid time is used up.
  useEffect(() => {
    if (!status || ending.current) return;
    const serverNow = now + offset.current;
    if (status.status === 'ringing' && Date.now() - startedAt.current > RING_SECONDS * 1000) {
      hangUp('no_answer');
    }
    if (
      status.status === 'connected' &&
      !status.can_pay_next_minute &&
      status.paid_until &&
      serverNow >= new Date(status.paid_until).getTime()
    ) {
      hangUp('no_balance');
    }
  }, [now, status, hangUp]);

  // 4. After the call: back to the home screen by itself.
  // The student ended it → half a second. Anything else (declined, no answer,
  // family hung up, no tokens...) → 4 seconds, so the student can read why.
  // Runs once, when the call ends. (It must not depend on `refresh`: refresh
  // changes every time the balance updates, which restarted this timer forever
  // and kept the kiosk stuck on the call-ended screen.)
  const studentEnded = !endReason || STUDENT_ENDED.includes(endReason);
  useEffect(() => {
    if (!over) return;
    setInCall(false);
    refresh();
    const t = setTimeout(() => goHome(), studentEnded ? 500 : END_MESSAGE_MS);
    return () => clearTimeout(t);
    // studentEnded: the server's reason can arrive just after we've left the live view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over, studentEnded]);

  // ---- Screens ----
  if (error) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.endTitle}>Can't call right now</Text>
        <Text style={styles.endSub}>{error}</Text>
        <Pressable style={styles.backButton} onPress={() => goHome()}>
          <Text style={styles.backButtonText}>Back</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  if (!call) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color="#fff" />
        <Text style={styles.endSub}>Starting the call…</Text>
      </SafeAreaView>
    );
  }

  if (over) {
    // Talk time, tokens and balance are shown only once the server has confirmed the end.
    const final = serverEnded ? status : null;
    // Real talk time, from the moment the family member joined until the call ended.
    const talked =
      final?.connected_at && final.ended_at
        ? (new Date(final.ended_at).getTime() - new Date(final.connected_at).getTime()) / 1000
        : 0;
    // The family member's connection was lost shortly before the call ended (P6):
    // they didn't hang up, their internet dropped.
    const connectionLost =
      endReason === 'parent_left' && lost.current.names.length > 0 && Date.now() - lost.current.at < 40000;
    const endTitle = connectionLost
      ? `${lost.current.names.join(' and ')}'s connection was lost`
      : (END_TEXT[endReason ?? ''] ?? 'Call ended').replace('{name}', final?.ended_by ?? call.contact_name);
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.endTitle}>{endTitle}</Text>
        {final ? (
          <>
            <Text style={styles.endSub}>
              {final.connected_at
                ? `You talked for ${clock(talked)} · ${tokens(final.tokens_charged)} tokens used`
                : 'No tokens used.'}
            </Text>
            <Text style={styles.endBalance}>Balance: {tokens(final.balance)} tokens</Text>
          </>
        ) : null}
        {studentEnded ? null : (
          <Pressable style={styles.backButton} onPress={() => goHome()}>
            <Text style={styles.backButtonText}>OK</Text>
          </Pressable>
        )}
      </SafeAreaView>
    );
  }

  const connected = status?.status === 'connected';
  const serverNow = now + offset.current;
  const talkSecs = connected && status?.connected_at ? (serverNow - new Date(status.connected_at).getTime()) / 1000 : 0;
  const ringLeft = RING_SECONDS - (Date.now() - startedAt.current) / 1000; // countdown while ringing
  // Free call (price 0, fixed when the call started): no balance warnings.
  const freeCall = status ? Number(status.base_rate ?? status.rate) === 0 : false;
  const low = status && !freeCall ? Number(status.balance) <= LOW_BALANCE : false;

  // Conference: who's invited, and which of the student's contacts can still be added
  // (everyone not ringing or in the call right now).
  const people = status?.participants ?? [];
  const busySlots = people.filter((p) => p.state === 'ringing' || p.state === 'in_call').map((p) => p.slot);
  const callFull = busySlots.length >= MAX_FAMILY_IN_CALL;
  const addable = callFull ? [] : (session?.contacts ?? []).filter((c) => !busySlots.includes(c.slot));
  const conference = people.length > 1;


  return (
    <View style={styles.screen}>
      {/* Sound and pictures (phones only) */}
      <CallMedia
        serverUrl={call.livekit_url}
        token={call.token}
        video={call.call_type === 'video'}
        contactName={call.contact_name}
        onDisconnected={() => hangUp('hung_up', 'disconnected')}
        onHangUp={pressEnd}
        onLostChange={onLostChange}
        showControls={showControls}
        onTap={() => setShowControls((v) => !v)}
        topBarHeight={topBarHeight}
      />

      {/* Top bar: who, time, balance */}
      <SafeAreaView style={styles.top} edges={['top']} onLayout={(e) => setTopBarHeight(e.nativeEvent.layout.height)}>
        <View style={styles.nameRow}>
          <Text style={[styles.name, { flex: 1 }]} numberOfLines={1}>
            {conference ? 'Conference call' : call.contact_name}
          </Text>
          {addable.length > 0 ? (
            <Pressable
              style={({ pressed }) => [styles.addButton, pressed && { opacity: 0.7 }]}
              onPress={() => {
                setAddError(null);
                setPicking(true);
              }}>
              <Text style={styles.addButtonText}>+ Add person</Text>
            </Pressable>
          ) : null}
        </View>
        {/* On its own line, so it doesn't squeeze the call's name ("Conferenc…") */}
        {callFull ? <Text style={styles.fullText}>Call is full ({MAX_FAMILY_IN_CALL} family members)</Text> : null}
        <Text style={styles.state}>
          {connected
            ? `${call.call_type === 'video' ? 'Video' : 'Audio'} call · ${clock(talkSecs)}`
            : `Ringing… ${clock(Math.ceil(ringLeft))} left`}
        </Text>
        {/* 1-to-1, still ringing: the family member is on another call right now */}
        {!connected && !conference && people[0]?.state === 'ringing' && people[0]?.on_other_call ? (
          <Text style={styles.warning}>{people[0].name} is on another call right now. Still ringing…</Text>
        ) : null}
        {status ? (
          <Text style={[styles.balance, low && styles.balanceLow]}>
            {freeCall ? 'Free call' : `${tokens(status.balance)} tokens left · ${tokens(status.rate)}/min`}
          </Text>
        ) : null}
        {low && connected ? (
          <Text style={styles.warning}>
            {status?.can_pay_next_minute
              ? 'Low balance: the call will end when your tokens run out.'
              : `No tokens left: the call ends at ${clock(
                  (new Date(status!.paid_until!).getTime() - new Date(status!.connected_at!).getTime()) / 1000,
                )}.`}
          </Text>
        ) : null}

        {/* Conference: everyone invited and how they're doing */}
        {conference ? (
          <View style={styles.people}>
            {people.map((p) => (
              <View key={p.slot} style={[styles.person, p.state === 'in_call' && styles.personIn]}>
                <Text style={styles.personText}>
                  {p.name} · {p.state === 'ringing' && p.on_other_call ? 'on another call, ringing…' : STATE_TEXT[p.state]}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

      </SafeAreaView>

      {/* "Add person": the student's other contacts */}
      {picking ? (
        <View style={styles.pickerBack}>
          <View style={styles.picker}>
            <Text style={styles.pickerTitle}>Add someone to this call</Text>
            {/* Each family member has their own meter: base_rate a minute from the moment they join
                (server: charge_due_minutes). rate = all meters together right now. */}
            <Text style={styles.pickerSub}>
              {freeCall
                ? 'This call is free, also for everyone you add.'
                : `Each person costs ${tokens(status?.base_rate ?? status?.rate ?? 0)} tokens a minute, counted from the moment they answer. Now the call costs ${tokens(status?.rate ?? 0)} tokens a minute; with one more person it costs ${tokens((status?.rate ?? 0) + (status?.base_rate ?? status?.rate ?? 0))} tokens a minute.`}
            </Text>
            {addable.map((c) => (
              <Pressable
                key={c.slot}
                disabled={adding !== null}
                onPress={() => addPerson(c.slot)}
                style={({ pressed }) => [styles.pickRow, (pressed || adding === c.slot) && { opacity: 0.6 }]}>
                <View style={styles.pickAvatar}>
                  <Text style={styles.pickAvatarText}>{c.name.slice(0, 1).toUpperCase()}</Text>
                </View>
                <Text style={styles.pickName}>{c.name}</Text>
                {adding === c.slot ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.pickCall}>Call</Text>}
              </Pressable>
            ))}
            {addError ? <Text style={styles.pickError}>{addError}</Text> : null}
            <Pressable style={styles.pickCancel} onPress={() => setPicking(false)} disabled={adding !== null}>
              <Text style={styles.pickCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      ) : null}


    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#1b2a41' },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    padding: 20,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  name: { fontSize: 26, fontWeight: '800', color: '#fff' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  addButton: { backgroundColor: '#fff', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20 },
  addButtonText: { color: colors.primary, fontWeight: '800', fontSize: 15 },
  fullText: { color: '#dfe7ff', fontWeight: '700', fontSize: 14, marginTop: 2 },
  people: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  person: { backgroundColor: 'rgba(255,255,255,0.15)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14 },
  personIn: { backgroundColor: colors.success },
  personText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  pickerBack: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    padding: 20,
  },
  picker: { backgroundColor: '#fff', borderRadius: 16, padding: 18, gap: 6 },
  pickerTitle: { fontSize: 20, fontWeight: '800', color: colors.text },
  pickerSub: { fontSize: 14, color: colors.muted, marginBottom: 6 },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  pickAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#e3ebff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickAvatarText: { fontSize: 18, fontWeight: '800', color: colors.primary },
  pickName: { flex: 1, fontSize: 17, fontWeight: '600', color: colors.text },
  pickCall: { fontSize: 16, fontWeight: '800', color: colors.success },
  pickError: { color: colors.danger, fontSize: 14, marginTop: 4 },
  pickCancel: { marginTop: 8, alignItems: 'center', paddingVertical: 10 },
  pickCancelText: { fontSize: 16, fontWeight: '700', color: colors.muted },
  state: { fontSize: 18, color: '#dfe7ff', marginTop: 2 },
  balance: { fontSize: 16, color: '#dfe7ff', marginTop: 6, fontWeight: '600' },
  balanceLow: { color: '#ffb4b4' },
  warning: {
    marginTop: 10,
    backgroundColor: colors.danger,
    color: '#fff',
    fontWeight: '700',
    fontSize: 15,
    padding: 10,
    borderRadius: 10,
    overflow: 'hidden',
  },
  endTitle: { fontSize: 28, fontWeight: '800', color: '#fff', textAlign: 'center' },
  endSub: { fontSize: 18, color: '#dfe7ff', textAlign: 'center' },
  endBalance: { fontSize: 20, color: '#fff', fontWeight: '700', marginTop: 6 },
  backButton: { marginTop: 20, backgroundColor: '#fff', paddingHorizontal: 40, paddingVertical: 14, borderRadius: 12 },
  backButtonText: { fontSize: 18, fontWeight: '800', color: colors.primary },
});
