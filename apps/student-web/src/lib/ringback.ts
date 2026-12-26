// The ringing tone while a call rings, like a normal phone call.
let context: AudioContext | null = null;
let tone: Promise<AudioBuffer> | null = null;
let playing: AudioBufferSourceNode | null = null;
let wanted = false;

/** Call from a tap: browsers only allow sound after one. */
export function unlockAudio() {
  context ??= new AudioContext();
  void context.resume();
  tone ??= fetch('/sounds/ringback.wav')
    .then((reply) => reply.arrayBuffer())
    .then((bytes) => context!.decodeAudioData(bytes));
  tone.catch(() => (tone = null)); // no tone this time; try again on the next tap
}

export async function startRingback() {
  wanted = true;
  unlockAudio();
  const buffer = await tone?.catch(() => null);
  if (!wanted || !buffer || !context || playing) return;
  playing = context.createBufferSource();
  playing.buffer = buffer;
  playing.loop = true;
  playing.connect(context.destination);
  playing.start();
}

export function stopRingback() {
  wanted = false;
  playing?.stop();
  playing = null;
}
