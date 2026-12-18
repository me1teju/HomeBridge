// Spoken confirmation after a recharge (owner 2026-12-07): the phone says the amount and the
// new balance, e.g. "Recharged 100 rupees. Total balance 560 rupees." (said in rupees since
// owner 2026-12-18; 1 token = ₹1, the screens still show tokens). Uses the phone's own
// text-to-speech (expo-speech, an Indian English voice, a little fast) at media volume.
// Loaded lazily and wrapped: a build without expo-speech (older builds, Expo Go without it)
// simply says nothing. Same file in the Campus (admin) and Super apps.
type SpeechModule = typeof import('expo-speech');

let speech: SpeechModule | null | undefined;
function getSpeech(): SpeechModule | null {
  if (speech === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      speech = require('expo-speech') as SpeechModule;
    } catch {
      speech = null;
    }
  }
  return speech;
}

// 1 token = ₹1. 560 → "560 rupees", 1 → "1 rupee", 560.5 → "560 rupees 50 paise",
// 0.5 → "50 paise" (balances can be half-tokens).
function rupees(n: number) {
  const paise = Math.round(Math.abs(n) * 100);
  const r = Math.floor(paise / 100);
  const p = paise % 100;
  const sign = n < 0 ? 'minus ' : '';
  const rs = `${r} ${r === 1 ? 'rupee' : 'rupees'}`;
  if (p === 0) return sign + rs;
  return sign + (r === 0 ? `${p} paise` : `${rs} ${p} paise`);
}

// Speed (owner 2026-12-07): 1.5× was far too fast; 1.2× the first speed (0.95) → 1.15.
const RATE = 1.15;

// An Indian English voice from the phone's list (owner: Indian accent). Just asking for
// language 'en-IN' isn't enough: a phone without the downloaded en-IN voice falls back to
// another English (the OnePlus used British). Google's engine also lists en-IN voices that
// work over the internet; an offline one is preferred. Looked up once.
let voiceId: string | null | undefined;
async function indianVoice(s: SpeechModule): Promise<string | null> {
  if (voiceId !== undefined) return voiceId;
  try {
    const voices = (await s.getAvailableVoicesAsync()).filter((v) => /^en[-_]IN$/i.test(v.language));
    const offline = voices.find((v) => !/network/i.test(v.identifier));
    voiceId = (offline ?? voices[0])?.identifier ?? null;
  } catch {
    voiceId = null;
  }
  return voiceId;
}

// Always say SOMETHING (owner: a British voice is fine, silence is not). The Indian voice can
// fail (online-only voice without internet, a voice still downloading): then the same words are
// said again with the phone's normal voice (language only, the engine picks any English voice).
export async function sayRecharge(amount: number, balance: number) {
  const s = getSpeech();
  if (!s) return;
  const text = `Recharged ${rupees(Number(amount))}. Total balance ${rupees(Number(balance))}.`;
  const plain = () => {
    try {
      s.speak(text, { language: 'en-IN', rate: RATE });
    } catch {}
  };
  try {
    const voice = await indianVoice(s);
    s.stop();
    if (!voice) return plain();
    s.speak(text, {
      language: 'en-IN',
      voice,
      rate: RATE,
      onError: () => {
        voiceId = null; // don't try that voice again this session
        plain();
      },
    });
  } catch {
    plain();
  }
}
