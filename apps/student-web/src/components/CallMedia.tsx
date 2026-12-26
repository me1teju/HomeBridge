// The call's sound and pictures (LiveKit in the browser). Money, ringing and
// ending are the server's and the call screen's business.
import Mic from 'lucide-solid/icons/mic';
import MicOff from 'lucide-solid/icons/mic-off';
import Pause from 'lucide-solid/icons/pause';
import PhoneOff from 'lucide-solid/icons/phone-off';
import Volume from 'lucide-solid/icons/volume-2';
import Video from 'lucide-solid/icons/video';
import VideoOff from 'lucide-solid/icons/video-off';
import {
  ConnectionQuality,
  ConnectionState,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type Participant,
  type RemoteAudioTrack,
  type RemoteParticipant,
  type RemoteTrack,
} from 'livekit-client';
import { createEffect, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { canChooseOutput, pickOutputs } from '../lib/audioDevices.ts';
import { createStallWatch, type Heard } from '../lib/stall.ts';

export type CallMediaProps = {
  serverUrl: string;
  token: string;
  video: boolean;
  contactName: string;
  onDisconnected: () => void;
  /** The kiosk couldn't join, or has no microphone. */
  onFailed: (message: string) => void;
  onHangUp: () => void;
  onLostChange: (names: string[]) => void;
  showControls: boolean;
  onTap: () => void;
};

type Person = {
  id: string;
  name: string;
  track: Track | null;
  muted: boolean;
  paused: boolean;
  speaking: boolean;
  lost: boolean;
};

const toPerson = (p: RemoteParticipant): Person => {
  const camera = p.getTrackPublication(Track.Source.Camera);
  return {
    id: p.identity,
    name: p.name || 'Family',
    track: (camera && !camera.isMuted && camera.videoTrack) || null,
    muted: !!p.getTrackPublication(Track.Source.Microphone)?.isMuted,
    // The parent app says so when its screen is off.
    paused: p.attributes?.video_paused === '1',
    speaking: p.isSpeaking,
    lost: p.connectionQuality === ConnectionQuality.Lost,
  };
};

export default function CallMedia(props: CallMediaProps) {
  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    videoCaptureDefaults: { resolution: VideoPresets.h720.resolution, facingMode: 'user' },
    publishDefaults: { simulcast: true, videoCodec: 'vp8', videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360] },
    audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });

  const [people, setPeople] = createStore<Person[]>([]);
  const [self, setSelf] = createSignal<Track | null>(null);
  const [micOn, setMicOn] = createSignal(true);
  const [camOn, setCamOn] = createSignal(props.video);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [network, setNetwork] = createSignal<string | null>(null);
  const [blocked, setBlocked] = createSignal(false); // the browser is holding the sound back
  const [swapWanted, setSwapWanted] = createSignal(false);
  const [outputs, setOutputs] = createSignal({ handset: null as string | null, speaker: 'default' });
  const [onSpeaker, setOnSpeaker] = createSignal(false);
  const [devicesReady, setDevicesReady] = createSignal(false); // mute and camera can be used
  let silent: string[] = []; // no sound arriving from them
  const watchSound = createStallWatch(Date.now);
  let toggling = false;
  const sounds = new Map<RemoteTrack, HTMLMediaElement>();
  let gone = false;
  let joined = false;
  let lostNames = '';

  function sync() {
    const list = [...room.remoteParticipants.values()].map(toPerson);
    setPeople(reconcile(list, { key: 'id' }));
    const lost = [...new Set([...list.filter((p) => p.lost).map((p) => p.name), ...silent])];
    if (lost.join() !== lostNames) {
      lostNames = lost.join();
      props.onLostChange(lost);
    }
    const reconnecting =
      room.state === ConnectionState.Reconnecting || room.state === ConnectionState.SignalReconnecting;
    setNetwork(
      reconnecting
        ? 'Reconnecting… the internet is slow'
        : lost.length
          ? `${lost.join(' and ')}'s connection is weak…`
          : null,
    );
  }

  async function listen() {
    const heard: Heard[] = [];
    for (const p of room.remoteParticipants.values()) {
      const mic = p.getTrackPublication(Track.Source.Microphone);
      const track = mic && !mic.isMuted ? (mic.audioTrack as RemoteAudioTrack | undefined) : undefined;
      const stats = await track?.getReceiverStats().catch(() => undefined);
      heard.push({ id: p.identity, name: p.name || 'Family', packets: stats?.packetsReceived ?? null });
    }
    const now = watchSound(heard);
    if (gone || now.join() === silent.join()) return;
    silent = now;
    sync();
  }

  function localChanged() {
    setSelf(room.localParticipant.getTrackPublication(Track.Source.Camera)?.track ?? null);
  }

  async function findOutputs() {
    if (!canChooseOutput()) return;
    const found = pickOutputs(await Room.getLocalDevices('audiooutput', false).catch(() => []));
    const had = outputs().handset;
    setOutputs(found);
    // A handset that has just appeared gets the sound.
    if (found.handset && found.handset !== had) {
      setOnSpeaker(false);
      await room.switchActiveDevice('audiooutput', found.handset).catch(() => {});
    }
  }

  async function toggleOutput() {
    const { handset, speaker } = outputs();
    if (!handset) return;
    const next = !onSpeaker();
    setOnSpeaker(next);
    await room.switchActiveDevice('audiooutput', next ? speaker : handset).catch(() => {});
  }

  room
    .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) {
        const element = track.attach();
        element.style.display = 'none';
        document.body.appendChild(element);
        sounds.set(track, element);
      }
      sync();
    })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      const element = sounds.get(track);
      if (element) {
        track.detach(element);
        element.remove();
        sounds.delete(track);
      }
      sync();
    })
    .on(RoomEvent.Connected, sync)
    .on(RoomEvent.ParticipantConnected, sync)
    .on(RoomEvent.ParticipantDisconnected, sync)
    .on(RoomEvent.ParticipantNameChanged, sync)
    .on(RoomEvent.ParticipantAttributesChanged, sync)
    .on(RoomEvent.TrackMuted, sync)
    .on(RoomEvent.TrackUnmuted, sync)
    .on(RoomEvent.ActiveSpeakersChanged, sync)
    .on(RoomEvent.ConnectionStateChanged, sync)
    .on(RoomEvent.ConnectionQualityChanged, (_quality: unknown, _participant: Participant) => sync())
    .on(RoomEvent.LocalTrackPublished, localChanged)
    .on(RoomEvent.LocalTrackUnpublished, localChanged)
    .on(RoomEvent.AudioPlaybackStatusChanged, () => setBlocked(!room.canPlaybackAudio))
    .on(RoomEvent.MediaDevicesChanged, () => void findOutputs())
    .on(RoomEvent.Disconnected, () => {
      // A failed first connection also "disconnects": that is handled below.
      if (!gone && joined) props.onDisconnected();
    });

  async function start() {
    try {
      await room.connect(props.serverUrl, props.token);
    } catch (error) {
      console.warn('call connection failed', error);
      if (!gone) props.onFailed('Could not connect the call. Please check the internet and try again.');
      return;
    }
    if (gone) return void room.disconnect();
    joined = true;
    sync();
    await room.startAudio().catch(() => setBlocked(true));
    try {
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch (error) {
      console.warn('microphone failed', error);
      if (!gone) props.onFailed('Could not use the microphone. Please see the operator.');
      return;
    }
    if (gone) return; // ended meanwhile: don't open the camera now
    if (props.video) {
      await room.localParticipant.setCameraEnabled(true).catch((error) => {
        console.warn('camera failed', error);
        setCamOn(false);
        setProblem('The camera is not working. The call goes on without your picture.');
      });
    }
    localChanged();
    setDevicesReady(true);
    await findOutputs(); // device names are known once the microphone is allowed
  }

  function leave() {
    gone = true;
    room.removeAllListeners();
    sounds.forEach((element) => element.remove());
    void room.disconnect();
  }

  let soundCheck: ReturnType<typeof setInterval> | undefined;
  onMount(() => {
    window.addEventListener('beforeunload', leave);
    soundCheck = setInterval(() => void listen(), 2000);
    void start();
  });
  onCleanup(() => {
    clearInterval(soundCheck);
    window.removeEventListener('beforeunload', leave);
    leave();
  });

  // One change at a time, and the button shows what is really on.
  async function toggle(change: () => Promise<unknown>, show: () => void) {
    if (toggling) return;
    toggling = true;
    await change().catch((error) => console.warn('could not switch', error));
    show();
    toggling = false;
  }
  const me = room.localParticipant;
  const toggleMic = () =>
    toggle(
      () => me.setMicrophoneEnabled(!me.isMicrophoneEnabled),
      () => setMicOn(me.isMicrophoneEnabled),
    );
  const toggleCam = () =>
    toggle(
      () => me.setCameraEnabled(!me.isCameraEnabled),
      () => setCamOn(me.isCameraEnabled),
    );

  const showSelf = () => props.video && camOn() && !!self();
  // 1-to-1 only: tapping the small picture swaps it with the big one.
  const swapped = () => swapWanted() && showSelf() && people.length === 1 && !!people[0]?.track;

  return (
    <div class="absolute inset-0 bg-ink text-white" onClick={() => props.onTap()}>
      <Show
        when={props.video && people.length > 0}
        fallback={
          <div class="flex h-full flex-wrap content-center items-center justify-center gap-5 p-5">
            <Show when={people.length > 0} fallback={<Avatar name={props.contactName} big />}>
              <For each={people}>
                {(person) => (
                  <div class="flex w-40 flex-col items-center gap-2.5">
                    <Avatar name={person.name} big={people.length === 1} speaking={person.speaking} />
                    <p class="w-full truncate text-center text-lg font-bold">{person.name}</p>
                    <Show when={person.muted}>
                      <MutedBadge />
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </div>
        }
      >
        <div class={`grid h-full w-full ${people.length > 2 ? 'grid-cols-2' : 'grid-cols-1'} auto-rows-fr gap-0.5`}>
          <For each={people}>
            {(person) => (
              <div class="relative flex min-h-0 items-center justify-center overflow-hidden bg-[#22324c]">
                <Show
                  when={swapped() ? self() : !person.paused && person.track}
                  fallback={
                    <div class="flex flex-col items-center gap-2">
                      <Show when={person.paused} fallback={<Avatar name={person.name} />}>
                        <Pause size={40} />
                      </Show>
                      <p class="font-bold">{person.paused ? 'Video paused' : 'Camera off'}</p>
                    </div>
                  }
                >
                  {(track) => <VideoBox track={track() as Track} mirror={swapped()} cover={!swapped()} />}
                </Show>
                <div class="absolute bottom-36 left-2 flex items-center gap-2">
                  <Show when={people.length > 1}>
                    <span class="rounded-lg bg-black/45 px-2 py-0.5 font-bold">{person.name}</span>
                  </Show>
                  <Show when={person.muted}>
                    <MutedBadge />
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={showSelf()}>
        <button
          type="button"
          aria-label="Swap pictures"
          class="absolute right-4 bottom-36 h-[120px] w-[160px] overflow-hidden rounded-xl border-2 border-white bg-ink"
          onClick={(event) => {
            event.stopPropagation();
            setSwapWanted(!swapped());
          }}
        >
          <Show when={swapped() ? people[0]?.track : self()}>
            {(track) => <VideoBox track={track() as Track} mirror={!swapped()} />}
          </Show>
        </button>
      </Show>

      <Show when={problem()}>
        <p role="alert" class="absolute inset-x-6 top-[45%] mx-auto max-w-[420px] rounded-[10px] bg-danger p-3 text-center">
          {problem()}
        </p>
      </Show>
      <Show when={network() && !problem()}>
        <p role="status" class="pointer-events-none absolute inset-x-6 top-40 mx-auto w-fit rounded-full bg-black/75 px-[18px] py-3 text-base font-bold">
          {network()}
        </p>
      </Show>
      <Show when={blocked()}>
        <button
          type="button"
          class="absolute inset-x-6 top-[55%] mx-auto w-fit rounded-full bg-white px-6 py-3 text-lg font-extrabold text-primary"
          onClick={(event) => {
            event.stopPropagation();
            void room.startAudio().then(() => setBlocked(!room.canPlaybackAudio));
          }}
        >
          Tap to hear
        </button>
      </Show>

      <Show when={props.showControls}>
        <div
          class="absolute inset-x-0 bottom-0 flex items-start justify-evenly bg-black/45 pt-3.5 pb-4"
          onClick={(event) => event.stopPropagation()}
        >
          <Show when={devicesReady()} fallback={<span class="w-[70px]" />}>
            <Round label={micOn() ? 'Mute' : 'Unmute'} off={!micOn()} onClick={toggleMic}>
              <Show when={micOn()} fallback={<MicOff size={28} />}>
                <Mic size={28} />
              </Show>
            </Round>
          </Show>
          <button
            type="button"
            aria-label="End call"
            class="-mt-2 flex size-[74px] items-center justify-center rounded-full bg-danger"
            onClick={() => props.onHangUp()}
          >
            <PhoneOff size={34} />
          </button>
          <Show when={props.video && devicesReady()}>
            <Round label={camOn() ? 'Camera' : 'Camera off'} off={!camOn()} onClick={toggleCam}>
              <Show when={camOn()} fallback={<VideoOff size={28} />}>
                <Video size={28} />
              </Show>
            </Round>
          </Show>
          <Show when={outputs().handset}>
            <Round label={onSpeaker() ? 'Speaker' : 'Handset'} onClick={toggleOutput}>
              <Volume size={28} />
            </Round>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** One video, drawn with its own <video> element. */
function VideoBox(props: { track: Track; mirror?: boolean; cover?: boolean }) {
  let box!: HTMLDivElement;
  // A plain black square for several seconds looks broken: say what is happening.
  const [waiting, setWaiting] = createSignal(false);
  createEffect(() => {
    const track = props.track;
    const element = track.attach() as HTMLVideoElement;
    element.muted = true; // sound is played by its own audio element
    element.style.transform = props.mirror ? 'scaleX(-1)' : '';
    box.appendChild(element);
    const late = setTimeout(() => setWaiting(true), 700);
    const arrived = () => {
      clearTimeout(late);
      setWaiting(false);
    };
    element.addEventListener('playing', arrived);
    onCleanup(() => {
      arrived();
      element.removeEventListener('playing', arrived);
      track.detach(element);
      element.remove();
    });
  });
  return (
    <div class="relative h-full w-full">
      <div ref={box} class="h-full w-full" />
      <Show when={props.cover && waiting()}>
        <p class="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#22324c] text-lg font-bold">
          Connecting video…
        </p>
      </Show>
    </div>
  );
}

function Avatar(props: { name: string; big?: boolean; speaking?: boolean }) {
  return (
    <div
      class={`flex items-center justify-center rounded-full bg-tint font-extrabold text-primary ${
        props.big ? 'size-[140px] text-[60px]' : 'size-[88px] text-[38px]'
      } ${props.speaking ? 'ring-4 ring-[#4ade80]' : ''}`}
    >
      {props.name.slice(0, 1).toUpperCase()}
    </div>
  );
}

function MutedBadge() {
  return (
    <span aria-label="Muted" class="inline-flex rounded-full bg-black/60 p-1.5">
      <MicOff size={18} />
    </span>
  );
}

function Round(props: { label: string; off?: boolean; onClick: () => void; children: JSX.Element }) {
  return (
    <button type="button" class="flex w-[70px] flex-col items-center" onClick={() => props.onClick()}>
      <span class={`flex size-[58px] items-center justify-center rounded-full ${props.off ? 'bg-white text-ink' : 'bg-white/20'}`}>
        {props.children}
      </span>
      <span class="mt-1.5 text-[13px] font-semibold">{props.label}</span>
    </button>
  );
}
