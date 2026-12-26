// Browser version of the call's sound and video (the phone version is
// CallMedia.native.tsx). Uses LiveKit's browser library, so a laptop can be the
// kiosk or a parent while testing: camera, microphone, everyone's video, and
// conference calls. All billing is still done by the server.
// The same file is in apps/kiosk and apps/parent (copies): change both.
import { MaterialIcons } from '@expo/vector-icons';
import {
  ConnectionQuality,
  ConnectionState,
  LocalVideoTrack,
  type Participant,
  RemoteTrack,
  Room,
  RoomEvent,
  Track,
  type TrackPublication,
} from 'livekit-client';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { panelRequired, usePanelConnected } from '@/lib/panel';
import { usePanelMenu } from '@/lib/panelKeys';
import { colors } from '@/lib/theme';

export type CallMediaProps = {
  serverUrl: string;
  token: string;
  video: boolean;
  contactName: string;
  onDisconnected: () => void;
  onHangUp: () => void;
  /** false = the buttons are hidden (tap the picture to bring them back). */
  showControls?: boolean;
  /** Tapping the picture (not a button). */
  onTap?: () => void;
  /** Height of the top bar: the conference grid starts below it. */
  topBarHeight?: number;
  /** Phones only: names of family members whose connection is lost (never called in the browser). */
  onLostChange?: (names: string[]) => void;
  /** Pi front panel: open the "Add person" list (undefined = nobody can be added now). */
  onAddPerson?: () => void;
  /** Pi front panel: something drawn over the call has the buttons. */
  panelPaused?: boolean;
};

// Raspberry Pi: send a tall 3:4 picture. A webcam's wide one loses both sides on the family
// member's phone, while the student's own preview still showed them. The browser cuts it out of
// the middle, so the preview is exactly what is sent.
const TALL = { width: 540, height: 720, frameRate: 24, aspectRatio: 3 / 4 };

const BAR_HEIGHT = 113; // the row of buttons at the bottom

type Tile = { id: string; who: string; name: string; track: RemoteTrack | LocalVideoTrack };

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
  onAddPerson,
  panelPaused,
}: CallMediaProps) {
  const [room] = useState(
    () =>
      new Room({
        adaptiveStream: true,
        dynacast: true,
        ...(panelRequired ? { videoCaptureDefaults: { resolution: TALL } } : null),
      }),
  );
  const [remotes, setRemotes] = useState<Tile[]>([]);
  const [self, setSelf] = useState<LocalVideoTrack | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(video);
  const [problem, setProblem] = useState<string | null>(null);
  const [swappedWish, setSwappedWish] = useState(false); // true = my camera big, family small
  // Everyone else in the call, whose camera is off, and who is talking.
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [camsOff, setCamsOff] = useState<Set<string>>(new Set());
  const [speaking, setSpeaking] = useState<Set<string>>(new Set());
  // "Reconnecting…" / "<name>'s connection is weak…" (like the phone version).
  const [net, setNet] = useState<string | null>(null);
  const leaving = useRef(false);
  const disconnectedRef = useRef(onDisconnected);
  disconnectedRef.current = onDisconnected;

  useEffect(() => {
    const audioEls = new Map<string, HTMLMediaElement>();

    const onSubscribed = (track: RemoteTrack, pub: TrackPublication, p: Participant) => {
      if (track.kind === Track.Kind.Audio) {
        // Sound: a hidden <audio> element per person.
        const el = track.attach();
        el.style.display = 'none';
        document.body.appendChild(el);
        audioEls.set(pub.trackSid, el);
      } else if (track.source === Track.Source.Camera) {
        setRemotes((old) => [
          ...old.filter((t) => t.id !== pub.trackSid),
          { id: pub.trackSid, who: p.identity, name: p.name || p.identity, track },
        ]);
      }
    };
    const onUnsubscribed = (track: RemoteTrack, pub: TrackPublication) => {
      const el = audioEls.get(pub.trackSid);
      if (el) {
        track.detach(el);
        el.remove();
        audioEls.delete(pub.trackSid);
      }
      setRemotes((old) => old.filter((t) => t.id !== pub.trackSid));
    };
    const onLocal = () => {
      const t = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
      setSelf(t instanceof LocalVideoTrack ? t : null);
    };
    const onGone = () => {
      if (!leaving.current) disconnectedRef.current();
    };
    const onPeople = () => {
      const all = [...room.remoteParticipants.values()];
      setPeople(all.map((p) => ({ id: p.identity, name: p.name || 'Family' })));
      setCamsOff(new Set(all.filter((p) => !p.isCameraEnabled).map((p) => p.identity)));
    };
    const onSpeakers = (list: Participant[]) => setSpeaking(new Set(list.map((p) => p.identity)));
    const onNet = () => {
      if (room.state === ConnectionState.Reconnecting || room.state === ConnectionState.SignalReconnecting) {
        return setNet('Reconnecting… the internet is slow');
      }
      const weak = [...room.remoteParticipants.values()]
        .filter((p) => p.connectionQuality === ConnectionQuality.Lost)
        .map((p) => p.name || 'Family');
      setNet(weak.length ? `${weak.join(' and ')}'s connection is weak…` : null);
    };

    room
      .on(RoomEvent.TrackSubscribed, onSubscribed)
      .on(RoomEvent.TrackUnsubscribed, onUnsubscribed)
      .on(RoomEvent.LocalTrackPublished, onLocal)
      .on(RoomEvent.LocalTrackUnpublished, onLocal)
      .on(RoomEvent.ParticipantConnected, onPeople)
      .on(RoomEvent.ParticipantDisconnected, onPeople)
      .on(RoomEvent.ParticipantNameChanged, onPeople)
      .on(RoomEvent.Connected, onPeople)
      .on(RoomEvent.TrackMuted, onPeople)
      .on(RoomEvent.TrackUnmuted, onPeople)
      .on(RoomEvent.TrackSubscribed, onPeople)
      .on(RoomEvent.TrackUnsubscribed, onPeople)
      .on(RoomEvent.ActiveSpeakersChanged, onSpeakers)
      .on(RoomEvent.ConnectionStateChanged, onNet)
      .on(RoomEvent.ConnectionQualityChanged, onNet)
      .on(RoomEvent.ParticipantDisconnected, onNet)
      .on(RoomEvent.Disconnected, onGone);

    (async () => {
      try {
        await room.connect(serverUrl, token);
        await room.localParticipant.setMicrophoneEnabled(true);
        if (video) await room.localParticipant.setCameraEnabled(true);
        await room.startAudio();
        onLocal();
      } catch (e) {
        console.warn('LiveKit (browser) failed', e);
        setProblem('Could not use the camera or microphone. Allow them in the browser and try again.');
      }
    })();

    return () => {
      leaving.current = true;
      room.removeAllListeners();
      audioEls.forEach((el) => el.remove());
      room.disconnect();
    };
  }, [room, serverUrl, token, video]);

  async function toggleMic() {
    await room.localParticipant.setMicrophoneEnabled(!micOn);
    setMicOn(!micOn);
  }
  async function toggleCam() {
    await room.localParticipant.setCameraEnabled(!camOn);
    setCamOn(!camOn);
  }

  // Tap the small picture: the student's own camera goes big and the family
  // member's goes small (tap again to swap back). Like the phone version.
  // Only in a 1-to-1 video call; a conference keeps its grid.
  const showSelf = video && !!self && camOn;
  const conference = video && people.length > 1;
  const canSwap = showSelf && !conference && remotes.length === 1;
  const swapped = swappedWish && canSwap;

  // Pi: the small picture is tall too, and big enough to check from a metre away.
  const { width, height } = useWindowDimensions();
  const selfWidth = Math.round(Math.min(200, width * 0.26, height * 0.185));
  const selfSize = panelRequired ? { width: selfWidth, height: Math.round((selfWidth * 4) / 3), bottom: 160 } : null;

  // Pi front panel: UP / DOWN along the row of buttons, OK presses, BACK ends the call.
  // Swapping comes first: harmless if OK is pressed without looking.
  const panel = usePanelConnected();
  const focus = usePanelMenu(
    panelPaused
      ? []
      : [
          ...(canSwap ? [{ id: 'swap', press: () => setSwappedWish(!swappedWish) }] : []),
          { id: 'mic', press: toggleMic },
          { id: 'end', press: onHangUp },
          ...(video ? [{ id: 'cam', press: toggleCam }] : []),
          ...(onAddPerson ? [{ id: 'add', press: onAddPerson }] : []),
        ],
    panelPaused ? undefined : onHangUp,
  );

  // Conference: everyone in one grid, me included (like WhatsApp), between the top bar and the
  // buttons so nobody is hidden. All squares are equal; cameras are mostly tall, so take the
  // number of columns whose squares come closest to 3:4.
  const everyone = [
    ...people.map((p) => ({
      ...p,
      track: camsOff.has(p.id) ? undefined : remotes.find((t) => t.who === p.id)?.track,
      mine: false,
    })),
    { id: 'me', name: 'You', track: (showSelf && self) || undefined, mine: true },
  ];
  const gridHeight = Math.max(1, height - topBarHeight - BAR_HEIGHT);
  const offBy = (c: number) => Math.abs(Math.log(width / c / (gridHeight / Math.ceil(everyone.length / c)) / 0.75));
  const cols = everyone.map((_, i) => i + 1).reduce((best, c) => (offBy(c) < offBy(best) ? c : best));
  const rows: (typeof everyone)[] = [];
  for (let i = 0; i < everyone.length; i += cols) rows.push(everyone.slice(i, i + cols));

  return (
    <Pressable style={styles.box} onPress={onTap}>
      {conference ? (
        <View style={[styles.fill, { paddingTop: topBarHeight, paddingBottom: BAR_HEIGHT }]}>
          {rows.map((row) => (
            <View key={row[0].id} style={styles.gridRow}>
              {row.map((p) => (
                <View
                  key={p.id}
                  style={[styles.gridCell, { width: `${100 / cols}%` }, speaking.has(p.id) && styles.gridSpeaking]}>
                  {p.track ? (
                    <VideoBox track={p.track} mirror={p.mine} />
                  ) : (
                    <View style={[styles.fill, styles.center]}>
                      <View style={[styles.avatar, styles.avatarMid]}>
                        <Text style={[styles.avatarText, { fontSize: 38 }]}>{p.name.slice(0, 1).toUpperCase()}</Text>
                      </View>
                      <MaterialIcons name="videocam-off" size={24} color="#dfe7ff" style={{ marginTop: 8 }} />
                    </View>
                  )}
                  <Text style={styles.gridName}>{p.name}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      ) : swapped ? (
        <>
          <View style={styles.fill}>
            <VideoBox track={self!} mirror whole={panelRequired} />
          </View>
          <Pressable style={[styles.self, selfSize]} onPress={() => setSwappedWish(false)}>
            <VideoBox track={remotes[0].track} />
          </Pressable>
        </>
      ) : video && remotes.length > 0 ? (
        <View style={styles.fill}>
          <VideoBox track={remotes[0].track} />
        </View>
      ) : !video && people.length > 0 ? (
        // Audio call: a circle + name for each person (green ring while talking), like the phone.
        <View style={[styles.fill, styles.center, styles.people]}>
          {people.map((p) => (
            <View key={p.id} style={[styles.person, people.length === 1 && { width: 220 }]}>
              <View
                style={[
                  styles.avatar,
                  people.length > 1 && styles.avatarMid,
                  speaking.has(p.id) && styles.avatarSpeaking,
                ]}>
                <Text style={[styles.avatarText, people.length > 1 && { fontSize: 38 }]}>
                  {p.name.slice(0, 1).toUpperCase()}
                </Text>
              </View>
              <Text style={[styles.personName, people.length === 1 && { fontSize: 22 }]} numberOfLines={1}>
                {p.name}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={[styles.fill, styles.center]}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{contactName.slice(0, 1).toUpperCase()}</Text>
          </View>
        </View>
      )}

      {/* My own camera, small, bottom right (tap it to make it big) */}
      {showSelf && !swapped && !conference ? (
        <Pressable style={[styles.self, selfSize]} onPress={() => setSwappedWish(true)}>
          <VideoBox track={self!} mirror />
        </Pressable>
      ) : null}

      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {net && !problem ? (
        <View pointerEvents="none" style={styles.netBanner}>
          <ActivityIndicator color="#fff" size="small" />
          <Text style={styles.netText}>{net}</Text>
        </View>
      ) : null}

      {/* Buttons: mute, end (in the middle), camera. With a front panel also swap and add person. */}
      <View style={[styles.bar, !showControls && { opacity: 0 }]} pointerEvents={showControls ? 'auto' : 'none'}>
        {panel && canSwap ? (
          <Round icon="swap-horiz" label="Swap view" onPress={() => setSwappedWish(!swappedWish)} focus={focus('swap')} />
        ) : null}
        <Round
          icon={micOn ? 'mic' : 'mic-off'}
          label={micOn ? 'Mute' : 'Unmute'}
          off={!micOn}
          onPress={toggleMic}
          focus={focus('mic')}
        />
        <Pressable
          ref={focus('end').ref}
          style={({ pressed }) => [styles.end, focus('end').style, pressed && { opacity: 0.7 }]}
          onPress={onHangUp}>
          <MaterialIcons name="call-end" size={34} color="#fff" />
        </Pressable>
        {video ? (
          <Round
            icon={camOn ? 'videocam' : 'videocam-off'}
            label={camOn ? 'Camera' : 'Camera off'}
            off={!camOn}
            onPress={toggleCam}
            focus={focus('cam')}
          />
        ) : null}
        {panel && onAddPerson ? (
          <Round icon="person-add" label="Add person" onPress={onAddPerson} focus={focus('add')} />
        ) : null}
      </View>
    </Pressable>
  );
}

// One video, drawn with the browser's own <video> element (inside a View, which is a <div> on the web).
// whole = show all of the picture (bars at the sides) instead of filling the box.
function VideoBox({
  track,
  mirror,
  whole,
}: {
  track: RemoteTrack | LocalVideoTrack;
  mirror?: boolean;
  whole?: boolean;
}) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    const box = ref.current as unknown as HTMLElement | null;
    if (!box) return;
    const el = track.attach();
    el.style.width = '100%';
    el.style.height = '100%';
    el.style.objectFit = whole ? 'contain' : 'cover';
    if (mirror) el.style.transform = 'scaleX(-1)';
    box.appendChild(el);
    return () => {
      track.detach(el);
      el.remove();
    };
  }, [track, mirror, whole]);
  return <View ref={ref} style={styles.fill} />;
}

function Round({
  icon,
  label,
  onPress,
  off,
  focus,
}: {
  icon: keyof typeof MaterialIcons.glyphMap;
  label: string;
  onPress: () => void;
  off?: boolean;
  focus?: ReturnType<ReturnType<typeof usePanelMenu>>;
}) {
  return (
    <Pressable ref={focus?.ref} onPress={onPress} style={({ pressed }) => [styles.roundWrap, pressed && { opacity: 0.6 }]}>
      <View style={[styles.round, off && styles.roundOff, focus?.style]}>
        <MaterialIcons name={icon} size={28} color={off ? colors.text : '#fff'} />
      </View>
      <Text style={styles.roundLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, backgroundColor: '#1b2a41' },
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  gridRow: { flex: 1, flexDirection: 'row', justifyContent: 'center' },
  gridCell: { borderWidth: 3, borderColor: '#1b2a41', borderRadius: 10, overflow: 'hidden' },
  gridSpeaking: { borderColor: '#4ade80' },
  gridName: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    color: '#fff',
    fontWeight: '700',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  avatar: {
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: '#e3ebff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 60, fontWeight: '800', color: colors.primary },
  avatarMid: { width: 88, height: 88, borderRadius: 44 },
  avatarSpeaking: { borderWidth: 4, borderColor: '#4ade80' },
  people: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', gap: 18, padding: 20 },
  person: { width: 120, alignItems: 'center' },
  personName: { color: '#fff', fontSize: 16, fontWeight: '700', marginTop: 10, textAlign: 'center' },
  self: {
    position: 'absolute',
    right: 16,
    bottom: 140,
    width: 160,
    height: 120,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: '#fff',
    backgroundColor: '#1b2a41',
  },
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
  problem: {
    position: 'absolute',
    top: '45%',
    alignSelf: 'center',
    color: '#fff',
    backgroundColor: colors.danger,
    padding: 12,
    borderRadius: 10,
    maxWidth: 420,
    textAlign: 'center',
  },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'flex-start',
    paddingTop: 14,
    paddingBottom: 18,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  roundWrap: { alignItems: 'center', minWidth: 70 },
  round: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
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
