import type { AnsweredCall, Session } from '@homebridge/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import CallMedia from '@/components/CallMedia';
import { endCallScreen, leaveLockScreen, markCallActive, setCallScreenOpen, whenHungUpOutside } from '@/lib/incoming';
import { api, apiUrl } from '@/lib/api';
import { colors } from '@/lib/theme';
import * as Ring from '../../modules/call-ring';

// The parent's side of a call. Parents are never charged; the student's
// tokens are counted by the server from the moment this phone joins.

const CALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clock(secs: number) {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function goHome() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export default function CallScreen() {
  // Anyone can make a link that opens this screen, so only a real call ID counts.
  const { id: given } = useLocalSearchParams<{ id: string }>();
  const id = given && CALL_ID.test(given) ? given : undefined;
  const [call, setCall] = useState<AnsweredCall | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  // Tap the picture to hide the buttons (to see the video better); tap again to show them.
  const [showControls, setShowControls] = useState(true);
  const [topBarHeight, setTopBarHeight] = useState(0); // the small self picture stays below it

  // Android's Back button does nothing while a call is running: only the red End
  // button ends a call. (Still works on "Connecting…", so nobody gets stuck there.)
  const inCall = useRef(false);
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => inCall.current);
    return () => sub.remove();
  }, []);
  const [now, setNow] = useState(Date.now());
  const joinedAt = useRef(Date.now());
  const ending = useRef(false);

  // Join only once the app is actually on screen. (Android doesn't let an app
  // in the background use the camera, so joining from behind Android's own
  // call screen fails.) iPhone joins at once: answering on the lock screen keeps
  // the app behind Apple's call screen, and CallKit lets it talk from there.
  const [onScreen, setOnScreen] = useState(Platform.OS === 'ios' || AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') setOnScreen(true);
    });
    return () => sub.remove();
  }, []);

  // This call's screen is open while this screen exists (a re-invite after it
  // closes must be able to open it again).
  // Leaving this screen in any way (Back on "Connecting…", hang-up, error) puts the app
  // back behind the lock screen (security audit 2026-12-06). During a call the screen stays.
  const mounted = useRef(true);
  useEffect(() => {
    if (!id) return;
    mounted.current = true;
    setCallScreenOpen(id);
    return () => {
      mounted.current = false;
      setCallScreenOpen(null);
      if (!inCall.current) leaveLockScreen();
    };
  }, [id]);

  // Answer: the server checks we were invited and the call is still on.
  const answered = useRef(false);
  useEffect(() => {
    if (!id) return goHome();
    if (!onScreen || answered.current) return;
    answered.current = true;
    (async () => {
      const { data, error } = await api.parent.answer(id);
      if (error) {
        endCallScreen(id);
        return setError(error.status === 0 ? 'Could not join the call.' : error.message);
      }
      // The parent left "Connecting…" (Back) before the answer came: don't join.
      if (!mounted.current) {
        console.log('HB-answer screen closed before joining', id);
        endCallScreen(id);
        return;
      }
      joinedAt.current = Date.now();
      markCallActive(id);
      setCall(data);
    })();
  }, [id, onScreen]);

  useEffect(() => {
    if (!call || ended) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [call, ended]);

  const hangUp = useCallback(() => {
    if (ending.current || !id) return;
    ending.current = true;
    // Tell the server we hung up on purpose, so we're out of the call at once.
    // (Leaving LiveKit alone would only count after a 15-second grace, which is
    // there for short internet drop-outs.) No internet: the grace does it.
    api.parent.leave(id).catch(() => {});
    endCallScreen(id); // also stops the system call screen
    setEnded(true);
  }, [id]);

  // iPhone: swiping the app away kills it at once, before hangUp can run. While
  // joined, the native part keeps what it needs to tell the server "left" itself
  // as the app closes. The access token lasts only 15 minutes, so it is renewed
  // before it gets close to running out and handed over again.
  useEffect(() => {
    if (Platform.OS !== 'ios' || !call || ended || !id || !Ring.canLeaveOnQuit()) return;
    let on = true;
    const give = (session: Session | null) => {
      if (on && session) Ring.setLeaveOnQuit(`${apiUrl}/v1/parent/calls/${id}/leave`, session.access_token);
    };
    const keepFresh = async () => {
      const session = await api.auth.getSession();
      give(session);
      // Renewing reports TOKEN_REFRESHED below, which hands over the new token.
      if (session && session.expiresAt - Date.now() / 1000 < 5 * 60) await api.auth.refresh();
    };
    const renew = () => keepFresh().catch(() => {});
    renew();
    const t = setInterval(renew, 60_000);
    const stop = api.auth.onChange((_e, session) => give(session));
    return () => {
      on = false;
      clearInterval(t);
      stop();
      Ring.clearLeaveOnQuit();
    };
  }, [call, ended, id]);

  // iPhone: hung up on Apple's call screen (lock screen) = the End button.
  useEffect(() => {
    whenHungUpOutside((callId) => {
      if (callId === id) hangUp();
    });
    return () => whenHungUpOutside(null);
  }, [id, hangUp]);

  // Call over, or couldn't join: back home by itself after half a second.
  useEffect(() => {
    if (!ended && !error) return;
    const t = setTimeout(goHome, 500);
    return () => clearTimeout(t);
  }, [ended, error]);

  inCall.current = !!call && !ended && !error;

  // Android (builds from 2026-12-01): while the call runs, an "Ongoing call"
  // notification keeps the microphone and camera working when the parent goes to
  // Home or another app, and a video call shrinks into a small floating window.
  // Older builds, iPhone and the browser: these do nothing.
  const live = !!call && !ended && !error;
  const isVideo = call?.call_type === 'video';
  useEffect(() => {
    if (!live || !id || !call) return;
    Ring.startOngoingCall(id, call.student_name, isVideo);
    if (isVideo) Ring.setPictureInPicture(true);
    return () => {
      Ring.setPictureInPicture(false); // also closes the small window if it's open
      Ring.stopOngoingCall();
    };
  }, [live, id, call, isVideo]);

  // "End call" in that notification (or the app swiped away) = the End button.
  useEffect(() => {
    const sub = Ring.onEndCallOutside((callId) => {
      if (callId === id) hangUp();
    });
    return () => sub?.remove();
  }, [id, hangUp]);

  // In the small floating window: only the pictures, no buttons or names.
  // (Also when the screen is very narrow: phones are at least 320 wide, the
  // small window ~130–250, in case Android's "now small" message is missed.)
  const [pipEvent, setPipEvent] = useState(false);
  useEffect(() => {
    const sub = Ring.onPictureInPicture(setPipEvent);
    return () => sub?.remove();
  }, []);
  const { width, height } = useWindowDimensions();
  // Also ask Android directly when the app comes back or the window changes size:
  // the "left the small window" message can be missed (vivo, 2026-12-05: back from
  // the Camera app the call stayed in the small-window look, with no buttons, or
  // fully black).
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sync = () => setPipEvent(Ring.isInPictureInPicture());
    sync();
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      sync();
      // Back on screen (unlocked, back from another app or the small window):
      // always show the buttons. Samsung, 2026-12-08: after lock + unlock the
      // call came back with no buttons at all until the screen was tapped (P14).
      setShowControls(true);
    });
    return () => sub.remove();
  }, [width, height]);
  // The small window is small: a stale "in the small window" message on a
  // full-size screen must not hide the buttons (P14). Full-screen phones are at
  // least ~600 tall; the small window is well under 500.
  const pip = Platform.OS === 'android' && (width < 300 || (pipEvent && height < 500));

  // Keep the screen on while the call is running (it used to dim and lock
  // mid-call). Back to normal when the call ends or this screen closes.
  const keepOn = !!call && !ended && !error;
  useEffect(() => {
    if (!keepOn) return;
    activateKeepAwakeAsync('homebridge-call').catch(() => {});
    return () => {
      deactivateKeepAwake('homebridge-call').catch(() => {});
    };
  }, [keepOn]);

  if (error || ended) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <Text style={styles.title}>{error ? "Couldn't join" : 'Call ended'}</Text>
        <Text style={styles.sub}>{error ?? `${clock((now - joinedAt.current) / 1000)}`}</Text>
        {error ? (
          <Pressable style={styles.back} onPress={goHome}>
            <Text style={styles.backText}>Back</Text>
          </Pressable>
        ) : null}
      </SafeAreaView>
    );
  }

  if (!call) {
    return (
      <SafeAreaView style={[styles.screen, styles.center]}>
        <ActivityIndicator size="large" color="#fff" />
        <Text style={styles.sub}>Connecting…</Text>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.screen}>
      <CallMedia
        serverUrl={call.livekit_url}
        token={call.token}
        video={call.call_type === 'video'}
        contactName={call.student_name}
        onDisconnected={hangUp}
        onHangUp={hangUp}
        showControls={showControls && !pip}
        pip={pip}
        topBarHeight={showControls && !pip ? topBarHeight : 0}
        onTap={() => setShowControls((v) => !v)}
      />
      <SafeAreaView
        onLayout={(e) => setTopBarHeight(e.nativeEvent.layout.height)}
        style={[styles.top, (!showControls || pip) && { opacity: 0 }]}
        edges={['top']}
        pointerEvents="none">
        <Text style={styles.name}>{call.student_name}</Text>
        <Text style={styles.state}>
          {call.call_type === 'video' ? 'Video' : 'Audio'} call · {clock((now - joinedAt.current) / 1000)}
        </Text>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#1b2a41' },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  title: { fontSize: 28, fontWeight: '800', color: '#fff' },
  sub: { fontSize: 18, color: '#dfe7ff', textAlign: 'center' },
  back: { marginTop: 20, backgroundColor: '#fff', paddingHorizontal: 40, paddingVertical: 14, borderRadius: 12 },
  backText: { fontSize: 18, fontWeight: '800', color: colors.primary },
  top: { position: 'absolute', top: 0, left: 0, right: 0, padding: 20, backgroundColor: 'rgba(0,0,0,0.35)' },
  name: { fontSize: 26, fontWeight: '800', color: '#fff' },
  state: { fontSize: 18, color: '#dfe7ff', marginTop: 2 },
});
