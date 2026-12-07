// Spoken confirmation after a recharge (owner 2026-12-07): the phone says the amount and the
// new balance, e.g. "Recharged 100 tokens. Total balance 560 tokens." Uses the phone's own
// text-to-speech (expo-speech, Indian English voice) at media volume.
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

// 560 → "560", 560.5 → "560.5" (the voice reads "560 point 5")
const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function sayRecharge(amount: number, balance: number) {
  const s = getSpeech();
  if (!s) return;
  try {
    s.stop();
    s.speak(`Recharged ${num(amount)} tokens. Total balance ${num(Number(balance))} tokens.`, {
      language: 'en-IN',
      rate: 0.95,
    });
  } catch {}
}
