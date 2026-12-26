// Phones only: the live audio/video part of a call (LiveKit), with the call buttons.
// It only shows and sends sound/pictures. All billing is done by the server.
import {
  AndroidAudioTypePresets,
  AudioSession,
  isTrackReference,
  LiveKitRoom,
  useLocalParticipant,
  useRemoteParticipants,
  useRoomContext,
  useSpeakingParticipants,
  useTracks,
  VideoTrack,
  type TrackReferenceOrPlaceholder,
} from '@livekit/react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { ConnectionState, LocalVideoTrack, ParticipantEvent, RoomEvent, Track, type Participant } from 'livekit-client';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, AppState, PanResponder, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '@/lib/language';
import { colors } from '@/lib/theme';
import * as Ring from '../../modules/call-ring';
import { AudioDeviceModule, AudioEngineMuteMode } from '@livekit/react-native-webrtc';

export type CallMediaProps = {
  serverUrl: string;
  token: string;
  video: boolean;
  contactName: string;
  onDisconnected: () => void;
  onHangUp: () => void;
  /** false = the buttons are hidden (tap the picture to bring them back). */
  showControls?: boolean;
  /** Height of the call screen's top bar while it shows (0 when hidden). */
  topBarHeight?: number;
  /** Tapping the picture (not a button). */
  onTap?: () => void;
  /** Android: the call is in the small floating window (only the pictures show). */
  pip?: boolean;
};

export default function CallMedia({
  serverUrl,
  token,
  video,
  contactName,
  onDisconnected,
  onHangUp,
  showControls = true,
  onTap,
  pip = false,
  topBarHeight = 0,
}: CallMediaProps) {
  // Where the sound starts (owner, 2026-12-04): video calls on the loudspeaker
  // (the phone is held away to see the picture), audio calls on the earpiece
  // (held to the ear), like a normal phone call. Earphones / Bluetooth win if connected.
  useEffect(() => {
    (async () => {
      // Android 12+: allow HomeBridge to see Bluetooth earphones (asked once).
      if (Platform.OS === 'android' && Number(Platform.Version) >= 31) {
        try {
          await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
        } catch {}
      }
      // iPhone: LiveKit's usual way of muting the microphone is copied by Apple's
      // call screen, which then flicked its mute button on and off (2026-11-30).
      // This way of muting stays inside the app.
      if (Platform.OS === 'ios') {
        try {
          await AudioDeviceModule.setMuteMode(AudioEngineMuteMode.InputMixer);
        } catch {}
      }
      await AudioSession.configureAudio({
        // Bluetooth earphones (or wired ones) if connected, otherwise the start output.
        android: {
          preferredOutputList: ['bluetooth', 'headset', startOutput(video)],
          audioTypeOptions: AndroidAudioTypePresets.communication,
        },
        // iPhone builds from 2026-11-30: the normal phone-call setting ('earpiece'),
        // with the loudspeaker switched on separately just below. LiveKit's 'speaker'
        // setting keeps forcing the loudspeaker, so Apple's call screen couldn't
        // move the sound to the earpiece or Bluetooth.
        ios: { defaultOutput: Ring.canChooseAudioRoute() ? 'earpiece' : startOutput(video) },
      });
      await AudioSession.startAudioSession();
      // iPhone: earphones (Bluetooth or wired) if connected, for audio and video calls;
      // otherwise loudspeaker for video and earpiece for audio. Done again here because
      // LiveKit's sound engine starts after CallKit's (and in-app Accept has no CallKit).
      if (Platform.OS === 'ios') {
        if (Ring.canSelectStartAudioRoute()) Ring.selectStartAudioRoute(video);
        else if (video && Ring.audioRoute() === 'earpiece') Ring.setAudioRoute('speaker'); // older iPhone builds
      }
    })();
    return () => {
      AudioSession.stopAudioSession();
    };
  }, []);

  // Height of the call buttons bar, so names and mute signs on the bottom row of
  // pictures sit above it instead of under it.
  const [barHeight, setBarHeight] = useState(0);
  // Free space for the small self picture: below the top bar and above the
  // buttons, or the screen's safe edges when they're hidden.
  const insets = useSafeAreaInsets();
  const selfTop = Math.max(topBarHeight, insets.top) + MARGIN;
  const selfBottom = (showControls && !pip ? barHeight : insets.bottom) + MARGIN;

  return (
    <LiveKitRoom
      serverUrl={serverUrl}
      token={token}
      connect
      audio
      video={video}
      // singlePeerConnection off (2026-12-05): with LiveKit's newer one-connection mode,
      // when a second family member joined, the first one's video kept arriving and
      // decoding but never reached the screen again (frozen or black square; kiosk
      // OnePlus, also with software decoding). Known React Native issues: livekit
      // client-sdk-js #2113 / #2194. Two connections (send + receive) as before 2.19.
      // adaptiveStream off (pitch test P3, 2026-12-09): with it, LiveKit stopped
      // receiving the kiosk's video whenever no picture showed it (app hidden, or
      // the pictures redrawn on return) and had to ask for it again, so it stayed
      // black for 5–15 s and started at the lowest quality. Now it keeps arriving
      // (a little more data while the parent is away from the call screen). The
      // kiosk keeps adaptiveStream: it never leaves the call screen.
      options={{ adaptiveStream: false, singlePeerConnection: false }}
      onDisconnected={onDisconnected}>
      {/* Tap anywhere on the picture to hide or show the buttons */}
      <Pressable style={styles.fill} onPress={onTap}>
        <Views video={video} contactName={contactName} pip={pip} selfTop={selfTop} selfBottom={selfBottom} labelBottom={(showControls && !pip ? barHeight : 0) + 8} />
      </Pressable>
      <Controls video={video} onHangUp={onHangUp} visible={showControls} onHeight={setBarHeight} />
      <ConnectionBanner selfText="Reconnecting… your internet is slow" />
    </LiveKitRoom>
  );
}

// A message while this phone's connection is reconnecting (weak mobile data):
// LiveKit drops the video for 10–30 s while it reconnects, and without this the
// parent only saw a blank screen (OnePlus on 5G, 2026-11-18). LiveKit itself
// gives up and ends the call if it can't get back.
function ConnectionBanner({ selfText }: { selfText: string }) {
  const room = useRoomContext();
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    const update = () =>
      setReconnecting(
        room.state === ConnectionState.Reconnecting || room.state === ConnectionState.SignalReconnecting,
      );
    update();
    room.on(RoomEvent.ConnectionStateChanged, update);
    return () => {
      room.off(RoomEvent.ConnectionStateChanged, update);
    };
  }, [room]);
  if (!reconnecting) return null;
  return (
    <View pointerEvents="none" style={styles.netBanner}>
      <ActivityIndicator color="#fff" size="small" />
      <Text style={styles.netText}>{selfText}</Text>
    </View>
  );
}

// Size of the small picture, and where it may sit (clear of the top bar and the buttons).
const TILE_W = 110;
const TILE_H = 160;
const MARGIN = 16;
const TOP_SAFE = 150;
const BOTTOM_SAFE = 150;
type Corner = 'tl' | 'tr' | 'bl' | 'br';

// Where the small self picture sits in a corner. top / bottom = the free space
// between the bars (owner, 2026-12-05): with the bars hidden it goes right to the
// screen's edges, like WhatsApp; with the bars showing it stays clear of them.
function cornerXY(c: Corner, w: number, h: number, top = TOP_SAFE, bottom = BOTTOM_SAFE) {
  return {
    x: c.endsWith('l') ? MARGIN : w - TILE_W - MARGIN,
    y: c.startsWith('t') ? top : h - TILE_H - bottom,
  };
}

// Big picture + small picture, like WhatsApp:
//  • drag the small picture: it snaps to the nearest corner
//  • tap the small picture: the two pictures swap places
// A camera that is switched on (a person with their camera off has no picture to show).
const hasVideo = (t: TrackReferenceOrPlaceholder) => isTrackReference(t) && !t.publication.isMuted;

// True while that person's microphone is muted (owner, 2026-12-05: show it like
// WhatsApp, a muted-microphone sign under their picture).
function useMicMuted(p: Participant | undefined) {
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (!p) return setMuted(false);
    const update = () => {
      const pub = p.getTrackPublication(Track.Source.Microphone);
      setMuted(!!pub && pub.isMuted);
    };
    update();
    p.on(ParticipantEvent.TrackMuted, update);
    p.on(ParticipantEvent.TrackUnmuted, update);
    p.on(ParticipantEvent.TrackPublished, update);
    p.on(ParticipantEvent.TrackUnpublished, update);
    return () => {
      p.off(ParticipantEvent.TrackMuted, update);
      p.off(ParticipantEvent.TrackUnmuted, update);
      p.off(ParticipantEvent.TrackPublished, update);
      p.off(ParticipantEvent.TrackUnpublished, update);
    };
  }, [p]);
  return muted;
}

// The muted-microphone sign (shown only while that person is muted).
function MicOff({ participant, size = 18 }: { participant: Participant | undefined; size?: number }) {
  const muted = useMicMuted(participant);
  if (!muted) return null;
  return (
    <View style={styles.micOff} accessibilityLabel="Muted">
      <MaterialIcons name="mic-off" size={size} color="#fff" />
    </View>
  );
}

// True while that person's phone says its video is paused (their screen is off):
// parents' phones set the label "video_paused" on themselves (2026-12-05).
function useVideoPaused(p: Participant | undefined) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!p) return setPaused(false);
    const update = () => setPaused(p.attributes?.video_paused === '1');
    update();
    p.on(ParticipantEvent.AttributesChanged, update);
    return () => {
      p.off(ParticipantEvent.AttributesChanged, update);
    };
  }, [p]);
  return paused;
}

function Views({
  video,
  contactName,
  pip,
  labelBottom,
  selfTop,
  selfBottom,
}: {
  video: boolean;
  contactName: string;
  pip: boolean;
  labelBottom: number;
  selfTop: number;
  selfBottom: number;
}) {
  // withPlaceholder: everyone in the call is listed, also people with their camera off.
  const tracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }], { onlySubscribed: false });
  // Everyone else in the call; the student (kiosk) first.
  const people = tracks
    .filter((t) => !t.participant.isLocal)
    .sort((a, b) => Number(b.participant.identity === 'kiosk') - Number(a.participant.identity === 'kiosk'));
  const remotes = people.filter(hasVideo); // ...with their camera on
  const remote = remotes[0];
  const local = tracks.find((t) => t.participant.isLocal && hasVideo(t));
  // Conference (2+ other people): everyone gets a square, camera on or off.
  const conference = people.length >= 2;
  // 1-to-1 with the camera off: their mute sign under the letter.
  const firstParticipant = people[0]?.participant;
  // The small self picture is rebuilt whenever the videos behind it change: when a
  // square switched between video and "camera off / Video paused", the small
  // picture on top of it could stay black (kiosk OnePlus, 2026-12-05).
  const videoKey = remotes.map((t) => (isTrackReference(t) ? t.publication.trackSid : '')).join(',');

  const [swapped, setSwapped] = useState(false); // false = family big, student small

  // Back from another app (e.g. WhatsApp): Android stopped our camera while we were
  // away, and the video pictures can stay black. Restart the camera and redraw them.
  const { localParticipant } = useLocalParticipant();
  const [resumeKey, setResumeKey] = useState(0);
  const pausedByUs = useRef(false); // our camera is paused because the screen is off
  // Wait a moment first: Android rebuilds the video surfaces itself when the app
  // comes back, and rebuilding ours at the same instant left one picture black
  // for good (seen on a OnePlus in a conference, 2026-11-18).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener('change', (s) => {
      if (timer) clearTimeout(timer);
      if (s === 'background') {
        // Screen off (or the app hidden) in a video call: pause our camera and tell
        // the others, who see "Video paused" (owner, 2026-12-05). Not when the call
        // has just gone into the small floating window (it reports "hidden" too).
        // Done at once: Android stops the app's timers while it's hidden, so a
        // "wait a moment" timer never ran (tested on a vivo, 2026-12-05).
        // A camera the parent switched off themselves is left alone.
        if (video && !Ring.isInPictureInPicture() && localParticipant.isCameraEnabled) {
          pausedByUs.current = true;
          localParticipant.setAttributes({ video_paused: '1' }).catch(() => {});
          localParticipant.setCameraEnabled(false).catch(() => {});
        }
        return;
      }
      if (s !== 'active') return;
      // Back on screen after a pause: camera on again (a fresh start, so no restart
      // below) and the "paused" label off.
      const resumed = pausedByUs.current;
      if (resumed) {
        pausedByUs.current = false;
        localParticipant.setCameraEnabled(true).catch(() => {});
        localParticipant.setAttributes({ video_paused: '' }).catch(() => {});
      }
      // Restart the camera a moment later in every case: another app (e.g. the
      // phone's Camera app) may have taken it while we were away, and switching it
      // back on at once can fail while that app is still letting go (vivo,
      // 2026-12-05: the parent's picture stayed black for the rest of the call).
      // After our own pause the camera was just switched on fresh: restarting it
      // again 1.2 s later gave the kiosk a second black gap (P3), so only redraw.
      timer = setTimeout(() => {
        const pub = localParticipant.getTrackPublication(Track.Source.Camera);
        if (!resumed && pub?.track instanceof LocalVideoTrack && !pub.isMuted) pub.track.restartTrack().catch(() => {});
        setResumeKey((k) => k + 1);
      }, resumed ? 1200 : 800);
    });
    return () => {
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [localParticipant, video]);

  // Back to full screen from the small floating window: restart the camera too.
  // The app counts as "on screen" while in the small window, so the restart above
  // ran while another app (opened from the window) still held the camera.
  const wasPip = useRef(pip);
  useEffect(() => {
    const leftPip = wasPip.current && !pip;
    wasPip.current = pip;
    if (!leftPip) return;
    const t = setTimeout(() => {
      const pub = localParticipant.getTrackPublication(Track.Source.Camera);
      if (pub?.track instanceof LocalVideoTrack && !pub.isMuted) pub.track.restartTrack().catch(() => {});
      setResumeKey((k) => k + 1);
    }, 800);
    return () => clearTimeout(t);
  }, [pip, localParticipant]);

  const box = useRef({ w: 0, h: 0 });
  const corner = useRef<Corner>('br');
  const pos = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const limits = useRef({ top: selfTop, bottom: selfBottom });
  limits.current = { top: selfTop, bottom: selfBottom };
  // The bars appeared or went away: glide the small picture to its new spot.
  useEffect(() => {
    const { w, h } = box.current;
    if (!w) return;
    Animated.spring(pos, {
      toValue: cornerXY(corner.current, w, h, selfTop, selfBottom),
      useNativeDriver: false,
    }).start();
  }, [selfTop, selfBottom, pos]);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderMove: (_e, g) => {
        const start = cornerXY(corner.current, box.current.w, box.current.h, limits.current.top, limits.current.bottom);
        pos.setValue({ x: start.x + g.dx, y: start.y + g.dy });
      },
      onPanResponderRelease: (_e, g) => {
        const { w, h } = box.current;
        const start = cornerXY(corner.current, w, h, limits.current.top, limits.current.bottom);
        if (Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6) {
          setSwapped((v) => !v); // a tap, not a drag
        } else {
          // Snap to the nearest corner
          const cx = start.x + g.dx + TILE_W / 2;
          const cy = start.y + g.dy + TILE_H / 2;
          corner.current = `${cy < h / 2 ? 't' : 'b'}${cx < w / 2 ? 'l' : 'r'}` as Corner;
        }
        Animated.spring(pos, { toValue: cornerXY(corner.current, w, h, limits.current.top, limits.current.bottom), useNativeDriver: false }).start();
      },
    }),
  ).current;

  if (!video) {
    // Audio call: everyone in the call, with their names (a conference shows all of them)
    return <AudioPeople contactName={contactName} />;
  }

  // What goes in the big and the small place
  const family = (small: boolean) =>
    remote && isTrackReference(remote) ? (
      <View key={`family-${small}-${resumeKey}`} style={styles.fill}>
        <VideoTrack trackRef={remote} style={styles.fill} objectFit="cover" zOrder={small ? 1 : 0} />
        {small ? null : <WaitingCover trackRef={remote} />}
      </View>
    ) : (
      <Avatar letter={contactName} small={small} participant={firstParticipant} />
    );
  const me = (small: boolean) =>
    local && isTrackReference(local) ? (
      <VideoTrack
        key={`me-${small}-${resumeKey}-${videoKey}`}
        trackRef={local}
        style={styles.fill}
        objectFit="cover"
        mirror
        zOrder={small ? 1 : 0}
      />
    ) : (
      <View style={[styles.fill, styles.center]}>
        <MaterialIcons name="videocam-off" size={small ? 28 : 56} color="#dfe7ff" />
      </View>
    );

  return (
    <View
      style={styles.fill}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        box.current = { w: width, h: height };
        pos.setValue(cornerXY(corner.current, width, height, limits.current.top, limits.current.bottom));
      }}>
      {/* Big picture. zOrder 0 = underneath. Other people's videos are always drawn by the
          same Grid (one person = one full-size cell), so when someone leaves a conference
          the student's picture stays where it is instead of being rebuilt (it went black). */}
      {swapped && !conference ? (
        me(false)
      ) : conference || remotes.length > 0 ? (
        <Grid tracks={conference ? people : remotes} resumeKey={resumeKey} labelBottom={labelBottom} />
      ) : (
        family(false)
      )}

      {/* Small picture: drag to move, tap to swap. zOrder 1 = drawn on top
          (without it, Android hides it behind the big one). */}
      {/* Left out in the small floating window (too small for two pictures; a video
          can't just be made see-through on Android). */}
      {pip ? null : (
        <Animated.View style={[styles.self, { transform: pos.getTranslateTransform() }]} {...pan.panHandlers}>
          {swapped && !conference ? family(true) : me(true)}
        </Animated.View>
      )}
    </View>
  );
}

// "Connecting video…" over someone's video until its first picture arrives (pitch
// test P3, 2026-12-09): after coming back to a call (Home, lock screen, another
// app) the picture stayed plain black for 5–15 s, which looked broken. Shown only
// if no picture arrives within 0.7 s; the time is logged as HB-video (adb logcat).
function WaitingCover({ trackRef }: { trackRef: TrackReferenceOrPlaceholder }) {
  const track = isTrackReference(trackRef)
    ? (trackRef.publication.track as unknown as
        | { getReceiverStats?: () => Promise<{ framesDecoded?: number } | undefined> }
        | undefined)
    : undefined;
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!track?.getReceiverStats) return;
    let stopped = false;
    let first: number | undefined;
    const start = Date.now();
    const showTimer = setTimeout(() => {
      if (!stopped) setShow(true);
    }, 700);
    const done = (text: string) => {
      stopped = true;
      clearTimeout(showTimer);
      setShow(false);
      console.log(`HB-video ${text} after ${Date.now() - start} ms`);
    };
    const tick = async () => {
      if (stopped) return;
      let frames: number | undefined;
      try {
        frames = (await track.getReceiverStats?.())?.framesDecoded;
      } catch {}
      if (stopped) return;
      if (frames !== undefined) {
        if (first === undefined) first = frames;
        else if (frames > first) return done('first picture');
      }
      if (Date.now() - start > 20000) return done('still no picture');
      setTimeout(tick, 300);
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(showTimer);
    };
  }, [track]);
  if (!show) return null;
  return (
    <View style={[styles.fill, styles.center, styles.waitCover]} pointerEvents="none">
      <ActivityIndicator color="#fff" />
      <Text style={styles.waitText}>Connecting video…</Text>
    </View>
  );
}

// Other people's video: one full-size picture, 1 column for 2 people, 2 columns for more.
// Names are shown only when there is more than one person.
function Grid({
  tracks,
  resumeKey,
  labelBottom,
}: {
  tracks: TrackReferenceOrPlaceholder[];
  resumeKey: number;
  labelBottom: number;
}) {
  const cols = tracks.length <= 2 ? 1 : 2;
  const rows: (typeof tracks)[] = [];
  for (let i = 0; i < tracks.length; i += cols) rows.push(tracks.slice(i, i + cols));
  return (
    <View style={styles.fill}>
      {rows.map((row, r) => (
        <View key={r} style={styles.gridRow}>
          {row.map((t) => (
              <View key={`${t.participant.identity}-${resumeKey}`} style={styles.gridCell}>
                {hasVideo(t) && isTrackReference(t) ? (
                  <>
                    <VideoTrack trackRef={t} style={styles.fill} objectFit="cover" zOrder={0} />
                    <WaitingCover trackRef={t} />
                  </>
                ) : (
                  // Camera off: their first letter in a circle instead of the picture.
                  <CameraOff name={t.participant.name || 'Family'} participant={t.participant} />
                )}
                <View style={[styles.gridLabel, r === rows.length - 1 && { bottom: labelBottom }]} pointerEvents="none">
                  {tracks.length > 1 ? <Text style={styles.gridName}>{t.participant.name || 'Family'}</Text> : null}
                  <MicOff participant={t.participant} />
                </View>
              </View>
            ))}
        </View>
      ))}
    </View>
  );
}

// A grid square for someone whose camera is off: first letter in a circle, and a
// camera-off sign (their name is shown at the bottom of the square as usual).
// Their screen is off: a pause sign and "Video paused" instead.
function CameraOff({ name, participant }: { name: string; participant: Participant }) {
  const t = useT();
  const paused = useVideoPaused(participant);
  return (
    <View style={[styles.fill, styles.center]}>
      <View style={[styles.avatar, styles.avatarMid]}>
        <Text style={[styles.avatarText, { fontSize: 38 }]}>{name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <MaterialIcons name={paused ? 'pause-circle-outline' : 'videocam-off'} size={24} color="#dfe7ff" style={{ marginTop: 8 }} />
      {paused ? <Text style={styles.pausedText}>{t('call.videoPaused')}</Text> : null}
    </View>
  );
}

// Audio call: a circle with the first letter and the name of each person in the
// call (the student first). The circle gets a green ring while that person is talking.
function AudioPeople({ contactName }: { contactName: string }) {
  const people = useRemoteParticipants();
  const speaking = new Set(useSpeakingParticipants().map((p) => p.identity));
  const list = [...people].sort((a, b) => Number(b.identity === 'kiosk') - Number(a.identity === 'kiosk'));
  if (list.length === 0) return <Avatar letter={contactName} />; // nobody else here yet
  const big = list.length === 1;
  return (
    <View style={[styles.fill, styles.center, styles.people]}>
      {list.map((p) => {
        const name = p.name || 'Family';
        return (
          <View key={p.identity} style={[styles.person, big && { width: 220 }]}>
            <View style={[styles.avatar, !big && styles.avatarMid, speaking.has(p.identity) && styles.avatarSpeaking]}>
              <Text style={[styles.avatarText, !big && { fontSize: 38 }]}>{name.slice(0, 1).toUpperCase()}</Text>
            </View>
            <Text style={[styles.personName, big && { fontSize: 22 }]} numberOfLines={1}>
              {name}
            </Text>
            <View style={{ marginTop: 6, minHeight: 26 }}>
              <MicOff participant={p} size={big ? 22 : 18} />
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Avatar({ letter, small, participant }: { letter: string; small?: boolean; participant?: Participant }) {
  return (
    <View style={[styles.fill, styles.center]}>
      <View style={[styles.avatar, small && styles.avatarSmall]}>
        <Text style={[styles.avatarText, small && { fontSize: 28 }]}>{letter.slice(0, 1).toUpperCase()}</Text>
      </View>
      {small ? null : (
        <View style={{ marginTop: 10 }}>
          <MicOff participant={participant} size={24} />
        </View>
      )}
    </View>
  );
}

// Where the sound comes out (Android's names). "headset" = wired earphones.
type Output = 'speaker' | 'earpiece' | 'headset' | 'bluetooth';
// Where a call's sound starts (without earphones): video = loudspeaker, audio = earpiece.
const startOutput = (video: boolean): 'speaker' | 'earpiece' => (video ? 'speaker' : 'earpiece');
const OUTPUT_LOOK: Record<Output, { icon: keyof typeof MaterialIcons.glyphMap; label: string }> = {
  speaker: { icon: 'volume-up', label: 'Speaker' },
  earpiece: { icon: 'hearing', label: 'Phone' },
  headset: { icon: 'headset', label: 'Earphones' },
  bluetooth: { icon: 'bluetooth-audio', label: 'Bluetooth' },
};

// The buttons at the bottom: mute, camera, end, flip (parents' phones), sound output.
// When hidden they stay in place (invisible), so they remember their settings.
function Controls({
  video,
  onHangUp,
  visible,
  onHeight,
}: {
  video: boolean;
  onHangUp: () => void;
  visible: boolean;
  onHeight: (h: number) => void;
}) {
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const [output, setOutput] = useState<Output>(startOutput(video));
  const outputRef = useRef<Output>(startOutput(video));
  const [front, setFront] = useState(true);

  // iPhone: Mute on Apple's call screen (or the earphones' button) mutes the app too.
  // Ignored until the microphone has been on once, so the call never starts muted by mistake.
  const micWasOn = useRef(false);
  const micOn = useRef(false);
  useEffect(() => {
    micOn.current = isMicrophoneEnabled;
    if (isMicrophoneEnabled) micWasOn.current = true;
  }, [isMicrophoneEnabled]);
  useEffect(() => {
    const sub = Ring.onCallMuted((muted) => {
      if (!micWasOn.current || micOn.current === !muted) return;
      localParticipant.setMicrophoneEnabled(!muted).catch(() => {});
    });
    return () => sub?.remove();
  }, [localParticipant]);

  function toggleMute() {
    const muted = isMicrophoneEnabled;
    localParticipant.setMicrophoneEnabled(!muted);
    if (Platform.OS === 'ios') Ring.setCallMuted(muted); // show the same on Apple's call screen
  }

  // Android: which outputs are there right now? (Bluetooth earphones come and go.)
  //  • Bluetooth connected (already at the start, or in the middle of the call):
  //    the sound moves to Bluetooth by itself. The button can still move it away.
  //  • The chosen one went away (e.g. Bluetooth switched off): back to the start output
  //    (loudspeaker for video calls, earpiece for audio calls).
  const [available, setAvailable] = useState<string[]>([]);
  const hadBluetooth = useRef(false);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const check = async () => {
      try {
        const list = await AudioSession.getAudioOutputs();
        setAvailable(list);
        const cur = outputRef.current;
        const hasBluetooth = list.includes('bluetooth');
        const newBluetooth = hasBluetooth && !hadBluetooth.current;
        hadBluetooth.current = hasBluetooth;
        if (newBluetooth && cur !== 'bluetooth') {
          outputRef.current = 'bluetooth';
          setOutput('bluetooth');
          await AudioSession.selectAudioOutput('bluetooth');
        } else if ((cur === 'bluetooth' || cur === 'headset') && !list.includes(cur)) {
          const back = startOutput(video);
          outputRef.current = back;
          setOutput(back);
          await AudioSession.selectAudioOutput(back);
        }
      } catch {}
    };
    check();
    const t = setInterval(check, 1500);
    return () => clearInterval(t);
  }, [video]);

  // iPhone (builds from 2026-11-30): same idea, but iPhone moves the sound itself
  // (Bluetooth connected → Bluetooth), so the button just shows where it is now.
  const iosRoutes = Platform.OS === 'ios' && Ring.canChooseAudioRoute();

  // iPhone (2026-12-15): switching Bluetooth earphones off mid video call left the call
  // silent (the button said Speaker; tapping it didn't help). The sound session or the
  // calling engine had stopped. Once the engine has been seen running, a stop that
  // lasts 3 s is repaired: session back on, sound to the right output, engine restarted.
  const engineSeen = useRef(false);
  const silentSince = useRef(0);
  const repairing = useRef(false);
  async function repairSound(why: string) {
    if (repairing.current || !Ring.canRepairCallAudio()) return;
    repairing.current = true;
    try {
      const sessionWasOff = Ring.repairCallAudio();
      let engineOn = AudioDeviceModule.isEngineRunning();
      console.log('HB-audio repair', why, 'sessionWasOff', sessionWasOff, 'engineOn', engineOn);
      if (!engineOn) {
        await AudioDeviceModule.stopPlayout().catch(() => {});
        await AudioDeviceModule.startPlayout().catch((e) => console.log('HB-audio playout', String(e)));
        if (micOn.current && !AudioDeviceModule.isRecording()) {
          await AudioDeviceModule.startRecording().catch((e) => console.log('HB-audio recording', String(e)));
        }
        engineOn = AudioDeviceModule.isEngineRunning();
        console.log('HB-audio engine restarted', engineOn);
      }
    } catch (e) {
      console.log('HB-audio repair failed', String(e));
    } finally {
      silentSince.current = 0;
      repairing.current = false;
    }
  }
  function soundLooksStopped() {
    try {
      const engineOn = AudioDeviceModule.isEngineRunning();
      if (engineOn) engineSeen.current = true;
      return engineSeen.current && (!engineOn || Ring.isAudioRouteEmpty());
    } catch {
      return false;
    }
  }

  useEffect(() => {
    if (!iosRoutes) return;
    const check = () => {
      if (soundLooksStopped()) {
        if (!silentSince.current) silentSince.current = Date.now();
        else if (Date.now() - silentSince.current >= 3000) repairSound('stopped 3 s');
      } else silentSince.current = 0;
      const list = Ring.audioRoutes();
      const cur = Ring.audioRoute() as Output | null;
      if (list) setAvailable(list);
      if (cur && cur !== outputRef.current) {
        outputRef.current = cur;
        setOutput(cur);
      }
    };
    check();
    const t = setInterval(check, 1500);
    return () => clearInterval(t);
  }, [iosRoutes]);

  // The order the sound button goes through: Speaker -> Phone (or Earphones) -> Bluetooth.
  const choices: Output[] =
    Platform.OS === 'android' || iosRoutes
      ? [
          'speaker',
          available.includes('headset') ? 'headset' : 'earpiece',
          ...(available.includes('bluetooth') ? (['bluetooth'] as Output[]) : []),
        ]
      : ['speaker', 'earpiece'];


  // Switch between the front and back camera.
  async function flipCamera() {
    const track = localParticipant.getTrackPublication(Track.Source.Camera)?.videoTrack;
    if (!(track instanceof LocalVideoTrack)) return;
    const next = !front;
    await track.restartTrack({ facingMode: next ? 'user' : 'environment' });
    setFront(next);
  }

  async function nextOutput() {
    const next = choices[(choices.indexOf(output) + 1) % choices.length];
    if (Platform.OS === 'android') await AudioSession.selectAudioOutput(next);
    else if (iosRoutes) {
      if (soundLooksStopped()) await repairSound('sound button');
      Ring.setAudioRoute(next); // the loudspeaker is a separate switch, see the start of the call
    } else await AudioSession.selectAudioOutput(next === 'speaker' ? 'force_speaker' : 'default'); // older iPhone builds
    outputRef.current = next;
    setOutput(next);
  }

  return (
    <SafeAreaView
      edges={['bottom']}
      onLayout={(e) => onHeight(e.nativeEvent.layout.height)}
      style={[styles.bar, !visible && { opacity: 0 }]}
      pointerEvents={visible ? 'auto' : 'none'}>
      <View style={styles.row}>
        <Round
          icon={isMicrophoneEnabled ? 'mic' : 'mic-off'}
          label={isMicrophoneEnabled ? 'Mute' : 'Unmute'}
          off={!isMicrophoneEnabled}
          onPress={toggleMute}
        />
        {video ? (
          <Round
            icon={isCameraEnabled ? 'videocam' : 'videocam-off'}
            label={isCameraEnabled ? 'Camera' : 'Camera off'}
            off={!isCameraEnabled}
            onPress={() => localParticipant.setCameraEnabled(!isCameraEnabled)}
          />
        ) : null}

        <Pressable style={({ pressed }) => [styles.end, pressed && { opacity: 0.7 }]} onPress={onHangUp}>
          <MaterialIcons name="call-end" size={34} color="#fff" />
        </Pressable>

        {video ? (
          <Round icon="flip-camera-android" label="Flip" onPress={flipCamera} disabled={!isCameraEnabled} />
        ) : null}
        <Round icon={OUTPUT_LOOK[output].icon} label={OUTPUT_LOOK[output].label} onPress={nextOutput} />
      </View>
    </SafeAreaView>
  );
}

function Round({
  icon,
  label,
  onPress,
  off,
  disabled,
}: {
  icon: keyof typeof MaterialIcons.glyphMap;
  label: string;
  onPress: () => void;
  off?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.roundWrap, (pressed || disabled) && { opacity: 0.5 }]}>
      <View style={[styles.round, off && styles.roundOff]}>
        <MaterialIcons name={icon} size={28} color={off ? colors.text : '#fff'} />
      </View>
      <Text style={styles.roundLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  waitCover: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(27,42,65,0.85)', gap: 10 },
  waitText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  netBanner: {
    position: 'absolute',
    top: 150,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(0,0,0,0.75)',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 24,
    maxWidth: '90%',
  },
  netText: { color: '#fff', fontSize: 16, fontWeight: '700', flexShrink: 1 },
  center: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#1b2a41' },
  avatar: {
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: '#e3ebff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 60, fontWeight: '800', color: colors.primary },
  self: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: TILE_W,
    height: TILE_H,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: '#fff',
    backgroundColor: '#1b2a41',
  },
  avatarSmall: { width: 60, height: 60, borderRadius: 30 },
  avatarMid: { width: 88, height: 88, borderRadius: 44 },
  avatarSpeaking: { borderWidth: 4, borderColor: '#4ade80' },
  pausedText: { color: '#dfe7ff', fontSize: 16, fontWeight: '600', marginTop: 4 },
  people: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', gap: 18, padding: 20 },
  person: { width: 120, alignItems: 'center' },
  personName: { color: '#fff', fontSize: 16, fontWeight: '700', marginTop: 10, textAlign: 'center' },
  gridRow: { flex: 1, flexDirection: 'row' },
  gridCell: { flex: 1, borderWidth: 1, borderColor: '#1b2a41', backgroundColor: '#1b2a41' },
  gridLabel: { position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6 },
  micOff: { backgroundColor: colors.danger, borderRadius: 999, padding: 5, alignSelf: 'center' },
  gridName: {
    color: '#fff',
    fontWeight: '700',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    overflow: 'hidden',
  },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: 14,
    paddingBottom: 18,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  row: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-start' },
  roundWrap: { alignItems: 'center', width: 70 },
  round: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // "off" (muted / camera off) = white button with dark icon, so it stands out
  roundOff: { backgroundColor: '#ffffff' },
  roundLabel: { color: '#fff', fontSize: 13, marginTop: 6, fontWeight: '600' },
  end: {
    width: 74,
    height: 74,
    borderRadius: 37,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -8,
  },
});
