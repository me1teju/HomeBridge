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
import { MaterialIcons } from '@expo/vector-icons';
import {
  ConnectionQuality,
  ConnectionState,
  LocalVideoTrack,
  ParticipantEvent,
  RoomEvent,
  Track,
  type Participant,
} from 'livekit-client';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, AppState, PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '@/lib/theme';

export type CallMediaProps = {
  serverUrl: string;
  token: string;
  video: boolean;
  contactName: string;
  onDisconnected: () => void;
  onHangUp: () => void;
  /** false = the buttons slide down out of sight (tap the picture to bring them back). */
  showControls?: boolean;
  /** Height of the call screen's top bar while it shows (0 when hidden). */
  topBarHeight?: number;
  /** Tapping the picture (not a button). */
  onTap?: () => void;
  /** Names of family members whose connection is lost right now (empty = all fine). */
  onLostChange?: (names: string[]) => void;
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
  topBarHeight = 0,
  onLostChange,
}: CallMediaProps) {
  // Sound goes to the plugged-in handset (3.5 mm or USB-C) if there is one,
  // otherwise to the loudspeaker. Never to the phone's small ear speaker
  // ("earpiece"): it isn't in the list, and the loudspeaker is always there first.
  useEffect(() => {
    (async () => {
      await AudioSession.configureAudio({
        android: { preferredOutputList: ['headset', 'speaker'], audioTypeOptions: AndroidAudioTypePresets.communication },
        ios: { defaultOutput: 'speaker' },
      });
      await AudioSession.startAudioSession();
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
  const selfBottom = (showControls ? barHeight : insets.bottom) + MARGIN;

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
      options={{ adaptiveStream: { pixelDensity: 'screen' }, singlePeerConnection: false }}
      onDisconnected={onDisconnected}>
      {/* Tap anywhere on the picture to hide or show the buttons */}
      <Pressable style={styles.fill} onPress={onTap}>
        <Views
          video={video}
          contactName={contactName}
          selfTop={selfTop}
          selfBottom={selfBottom}
          labelBottom={(showControls ? barHeight : 0) + 8} />
      </Pressable>
      <Controls video={video} onHangUp={onHangUp} visible={showControls} onHeight={setBarHeight} />
      <ConnectionBanner onLostChange={onLostChange} />
    </LiveKitRoom>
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
  labelBottom,
  selfTop,
  selfBottom,
}: {
  video: boolean;
  contactName: string;
  labelBottom: number;
  selfTop: number;
  selfBottom: number;
}) {
  // withPlaceholder: everyone in the call is listed, also people with their camera off.
  const tracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }], { onlySubscribed: false });
  const people = tracks.filter((t) => !t.participant.isLocal); // the family members in the call
  const remotes = people.filter(hasVideo); // ...with their camera on
  const remote = remotes[0];
  const local = tracks.find((t) => t.participant.isLocal && hasVideo(t));
  // Conference (2+ family members): everyone gets a square, camera on or off.
  const conference = people.length >= 2;
  // 1-to-1 with the camera off: their mute sign under the letter.
  const firstParticipant = people[0]?.participant;
  // The small self picture is rebuilt whenever the videos behind it change: when a
  // square switched between video and "camera off / Video paused", the small
  // picture on top of it could stay black (kiosk OnePlus, 2026-12-05).
  const videoKey = remotes.map((t) => (isTrackReference(t) ? t.publication.trackSid : '')).join(',');
  // 1-to-1: the parent's screen is off, so their video is paused.
  const firstPaused = useVideoPaused(people[0]?.participant);

  const [swapped, setSwapped] = useState(false); // false = family big, student small

  // Back on screen (or after another app, e.g. the phone's Camera app, took the
  // camera during the call): restart our camera and redraw the pictures. Without
  // this the kiosk's own picture, and what the family saw, stayed black for the
  // rest of the call (OnePlus, 2026-12-05). Same as the parent app. Wait a moment
  // first: Android rebuilds the video surfaces itself when the app comes back.
  const { localParticipant } = useLocalParticipant();
  const [resumeKey, setResumeKey] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener('change', (s) => {
      if (timer) clearTimeout(timer);
      if (s !== 'active') return;
      timer = setTimeout(() => {
        const pub = localParticipant.getTrackPublication(Track.Source.Camera);
        if (pub?.track instanceof LocalVideoTrack && !pub.isMuted) pub.track.restartTrack().catch(() => {});
        setResumeKey((k) => k + 1);
      }, 800);
    });
    return () => {
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [localParticipant]);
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
      <Avatar letter={contactName} small={small} paused={firstPaused} participant={firstParticipant} />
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
      {/* Big picture. zOrder 0 = underneath. Conference (2+ family videos): all of them in a grid. */}
      {/* Other people's videos are always drawn by the same Grid (one person = one
          full-size cell), so when someone leaves a conference the remaining picture
          stays where it is instead of being rebuilt (it went black on Android). */}
      {swapped && !conference ? (
        me(false)
      ) : conference || remotes.length > 0 ? (
        <Grid tracks={conference ? people : remotes} labelBottom={labelBottom} resumeKey={resumeKey} />
      ) : (
        family(false)
      )}

      {/* Small picture: drag to move, tap to swap. zOrder 1 = drawn on top
          (without it, Android hides it behind the big one). */}
      <Animated.View style={[styles.self, { transform: pos.getTranslateTransform() }]} {...pan.panHandlers}>
        {swapped && !conference ? family(true) : me(true)}
      </Animated.View>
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

// Conference: every family member (video, or a letter when their camera is off),
// 1 column for 2 people, 2 columns for more.
function Grid({
  tracks,
  labelBottom,
  resumeKey,
}: {
  tracks: TrackReferenceOrPlaceholder[];
  labelBottom: number;
  resumeKey: number;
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
  const paused = useVideoPaused(participant);
  return (
    <View style={[styles.fill, styles.center]}>
      <View style={[styles.avatar, styles.avatarMid]}>
        <Text style={[styles.avatarText, { fontSize: 38 }]}>{name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <MaterialIcons name={paused ? 'pause-circle-outline' : 'videocam-off'} size={24} color="#dfe7ff" style={{ marginTop: 8 }} />
      {paused ? <Text style={styles.pausedText}>Video paused</Text> : null}
    </View>
  );
}

// Audio call: a circle with the first letter and the name of each person in the
// call. The circle gets a green ring while that person is talking.
function AudioPeople({ contactName }: { contactName: string }) {
  const people = useRemoteParticipants();
  const speaking = new Set(useSpeakingParticipants().map((p) => p.identity));
  if (people.length === 0) return <Avatar letter={contactName} />; // nobody else here yet
  const big = people.length === 1;
  return (
    <View style={[styles.fill, styles.center, styles.people]}>
      {people.map((p) => {
        const name = p.name || contactName;
        return (
          <View key={p.identity} style={[styles.person, big && { width: 260 }]}>
            <View style={[styles.avatar, !big && styles.avatarMid, speaking.has(p.identity) && styles.avatarSpeaking]}>
              <Text style={[styles.avatarText, !big && { fontSize: 38 }]}>{name.slice(0, 1).toUpperCase()}</Text>
            </View>
            <Text style={[styles.personName, big && { fontSize: 24 }]} numberOfLines={1}>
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

function Avatar({
  letter,
  small,
  paused,
  participant,
}: {
  letter: string;
  small?: boolean;
  paused?: boolean;
  participant?: Participant;
}) {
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
      {/* Their screen is off: "Video paused" (not in the small picture, too little room) */}
      {paused && !small ? (
        <View style={[styles.center, { marginTop: 10 }]}>
          <MaterialIcons name="pause-circle-outline" size={28} color="#dfe7ff" />
          <Text style={styles.pausedText}>Video paused</Text>
        </View>
      ) : null}
    </View>
  );
}

// Handset or loudspeaker. Android doesn't tell us when a handset is plugged in or
// out, so we ask every 1.5 s. When a handset appears, sound moves to it (a kiosk
// with a handset starts every call on the handset). When it's unplugged, sound
// falls back to the loudspeaker by itself. The earpiece is never offered.
function useHandset() {
  const [plugged, setPlugged] = useState(false);
  const [onSpeaker, setOnSpeaker] = useState(false);
  useEffect(() => {
    let alive = true;
    let was = false;
    const check = async () => {
      let outputs: string[] = [];
      try {
        outputs = await AudioSession.getAudioOutputs();
      } catch {
        return;
      }
      if (!alive) return;
      const now = outputs.includes('headset');
      if (now && !was) {
        setOnSpeaker(false);
        AudioSession.selectAudioOutput('headset').catch(() => {});
      }
      was = now;
      setPlugged(now);
    };
    check();
    const timer = setInterval(check, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const toggle = () => {
    const next = !onSpeaker;
    setOnSpeaker(next);
    AudioSession.selectAudioOutput(next ? 'speaker' : 'headset').catch(() => {});
  };
  return { plugged, onSpeaker, toggle };
}

// The buttons at the bottom: mute, end, camera, and Handset/Speaker (only while
// a handset is plugged in; without one the loudspeaker is the only choice).
// Hidden = slid down below the screen edge (they stay in place, so they keep their state).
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
  const handset = useHandset();
  const slide = useRef(new Animated.Value(0)).current; // 0 = shown, 1 = hidden

  useEffect(() => {
    Animated.timing(slide, { toValue: visible ? 0 : 1, duration: 250, useNativeDriver: true }).start();
  }, [visible, slide]);

  return (
    <Animated.View
      style={[styles.barWrap, { transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [0, 220] }) }] }]}
      pointerEvents={visible ? 'box-none' : 'none'}>
    <SafeAreaView edges={['bottom']} style={styles.bar} onLayout={(e) => onHeight(e.nativeEvent.layout.height)}>
      <View style={styles.row}>
        <Round
          icon={isMicrophoneEnabled ? 'mic' : 'mic-off'}
          label={isMicrophoneEnabled ? 'Mute' : 'Unmute'}
          off={!isMicrophoneEnabled}
          onPress={() => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled)}
        />

        {/* End sits in the middle on video calls (Mute · End · Camera) */}
        <Pressable style={({ pressed }) => [styles.end, pressed && { opacity: 0.7 }]} onPress={onHangUp}>
          <MaterialIcons name="call-end" size={34} color="#fff" />
        </Pressable>

        {video ? (
          <Round
            icon={isCameraEnabled ? 'videocam' : 'videocam-off'}
            label={isCameraEnabled ? 'Camera' : 'Camera off'}
            off={!isCameraEnabled}
            onPress={() => localParticipant.setCameraEnabled(!isCameraEnabled)}
          />
        ) : null}

        {handset.plugged ? (
          <Round
            icon={handset.onSpeaker ? 'volume-up' : 'phone-in-talk'}
            label={handset.onSpeaker ? 'Speaker' : 'Handset'}
            onPress={handset.toggle}
          />
        ) : null}
      </View>
    </SafeAreaView>
    </Animated.View>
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

// How long no sound may arrive from a (not muted) family member before we say
// their connection is lost. Phones keep sending small packets even in silence
// (about every 0.4 s), so a quiet parent doesn't trigger it.
const LOST_AFTER_MS = 6000;

// A message while the connection is reconnecting (weak internet), or when a
// family member's connection is lost: without it the screen just went blank for
// 10–30 s (2026-11-18). LiveKit reconnects by itself.
// Pitch test P6 (2026-12-07): LiveKit's own "connection lost" report came too
// late or not at all (the student saw ~40 s of silence), so we also watch the
// sound packets arriving from each family member ourselves.
function ConnectionBanner({ onLostChange }: { onLostChange?: (names: string[]) => void }) {
  const room = useRoomContext();
  const [reconnecting, setReconnecting] = useState(false);
  const [weak, setWeak] = useState<string[]>([]); // LiveKit says "lost"
  const [stalled, setStalled] = useState<string[]>([]); // no sound packets for a while
  const seen = useRef(new Map<string, { packets: number; at: number }>());

  useEffect(() => {
    const update = () => {
      setReconnecting(
        room.state === ConnectionState.Reconnecting || room.state === ConnectionState.SignalReconnecting,
      );
      setWeak(
        [...room.remoteParticipants.values()]
          .filter((p) => p.connectionQuality === ConnectionQuality.Lost)
          .map((p) => p.name || 'Family'),
      );
    };
    update();
    room
      .on(RoomEvent.ConnectionStateChanged, update)
      .on(RoomEvent.ConnectionQualityChanged, update)
      .on(RoomEvent.ParticipantDisconnected, update);
    return () => {
      room
        .off(RoomEvent.ConnectionStateChanged, update)
        .off(RoomEvent.ConnectionQualityChanged, update)
        .off(RoomEvent.ParticipantDisconnected, update);
    };
  }, [room]);

  // Every 2 s: are sound packets still arriving from each family member?
  useEffect(() => {
    let stopped = false;
    const t = setInterval(async () => {
      const now = Date.now();
      const lost: string[] = [];
      for (const p of room.remoteParticipants.values()) {
        const pub = p.getTrackPublication(Track.Source.Microphone);
        const track = pub?.audioTrack as { getReceiverStats?: () => Promise<{ packetsReceived?: number } | undefined> } | undefined;
        if (!pub || pub.isMuted || !track?.getReceiverStats) {
          seen.current.delete(p.identity); // muted or no sound track: nothing to watch
          continue;
        }
        let packets: number | undefined;
        try {
          packets = (await track.getReceiverStats())?.packetsReceived;
        } catch {}
        if (packets === undefined) continue;
        const before = seen.current.get(p.identity);
        if (!before || packets > before.packets) seen.current.set(p.identity, { packets, at: now });
        else if (now - before.at >= LOST_AFTER_MS) lost.push(p.name || 'Family');
      }
      if (!stopped) setStalled((old) => (old.join('|') === lost.join('|') ? old : lost));
    }, 2000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [room]);

  const lostNames = [...new Set([...weak, ...stalled])];
  const lostKey = lostNames.join('|');
  useEffect(() => {
    onLostChange?.(lostKey ? lostKey.split('|') : []);
  }, [lostKey, onLostChange]);

  const text = reconnecting
    ? 'Reconnecting… the internet is slow'
    : lostNames.length
      ? `${lostNames.join(' and ')}'s connection was lost. Waiting for them…`
      : null;
  if (!text) return null;
  return (
    <View pointerEvents="none" style={styles.netBanner}>
      <ActivityIndicator color="#fff" size="small" />
      <Text style={styles.netText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  waitCover: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(27,42,65,0.85)', gap: 10 },
  waitText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  netBanner: {
    position: 'absolute',
    top: '38%', // below the call screen's top bar (it hid the banner at 150)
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
  person: { width: 130, alignItems: 'center' },
  personName: { color: '#fff', fontSize: 17, fontWeight: '700', marginTop: 10, textAlign: 'center' },
  barWrap: { position: 'absolute', left: 0, right: 0, bottom: 0 },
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
