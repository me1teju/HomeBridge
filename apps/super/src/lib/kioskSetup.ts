// "Set up kiosk phone" (2026-12-18): the steps the Super app runs over a USB-C cable to turn a
// factory-reset phone into a kiosk: the same as the laptop / Bugjaeger way in docs/kiosk-setup.md.
// The phone code is modules/kiosk-setup; the screen is app/kiosks/setup-phone.tsx.
import { KioskSetup, type ApkInfo } from '../../modules/kiosk-setup';

// The kiosk app that gets installed. AFTER EVERY NEW KIOSK BUILD: put its APK link here (EAS →
// project kiosk → the build → Install link ending in .apk) and send a Super app EAS Update, or
// new kiosks get the older app. The signing checksum stays the same for every kiosk build (same
// EAS key); the Super app refuses any file that isn't signed with it.
export const KIOSK_APP = {
  url: 'https://expo.dev/artifacts/eas/ix5AVaiPsKovrNRK3jyagcTNb0tF9dVs6z4hM9iNtkE.apk',
  label: 'kiosk build of 12 Dec 2026 (card login)',
  certSha256: 'FUpgpkL5DrovUvvCPH81aKk8u8KYIeJrCu8kPs1SJeY',
  packageName: 'com.homebridge.kiosk',
  admin: 'com.homebridge.kiosk/expo.modules.kiosklock.KioskAdminReceiver',
};

export type StepId = 'download' | 'connect' | 'check' | 'install' | 'owner' | 'internet';
export type StepStatus = 'waiting' | 'working' | 'done' | 'failed' | 'warning';

export const STEPS: { id: StepId; title: string }[] = [
  { id: 'download', title: 'Get the kiosk app' },
  { id: 'connect', title: 'Connect to the kiosk phone' },
  { id: 'check', title: 'Check the kiosk phone' },
  { id: 'install', title: 'Install the kiosk app' },
  { id: 'owner', title: 'Make it a kiosk (Device Owner)' },
  { id: 'internet', title: 'Check its internet' },
];

export type Report = (id: StepId, status: StepStatus, note?: string) => void;

export type SetupOutcome =
  | { ok: true; model: string; internet: boolean }
  | { ok: false; error: string };

class StepError extends Error {}

function firstLine(text: string) {
  const line = text.trim().split('\n').find((l) => l.trim()) ?? '';
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

const NO_ACCOUNTS_HELP =
  'Android only allows a kiosk on a phone with no accounts. Factory reset it, and during setup skip the Google account (and any other account).';

async function shell(command: string): Promise<string> {
  const r = await KioskSetup!.shell(command);
  if (!r.ok) throw new StepError(r.error);
  return r.output;
}

// Turn Android's reply to "dpm set-device-owner" into plain English.
function ownerError(output: string): string {
  const o = output.toLowerCase();
  if (o.includes('account')) return `The kiosk phone has an account on it. ${NO_ACCOUNTS_HELP}`;
  if (o.includes('unknown admin')) return 'The kiosk app isn\'t fully installed yet. Tap Try again.';
  if (o.includes('already') && o.includes('owner')) return 'Another app already manages this phone. Factory reset it first.';
  if (o.includes('several users') || o.includes('multiple users'))
    return 'This phone has more than one user (e.g. a guest or second user). Factory reset it first.';
  if (o.includes('provisioned') || o.includes('already set up'))
    return 'Android says this phone was already set up. Factory reset it and skip the Google account during setup.';
  return `Android refused: ${firstLine(output) || 'no reason given'}.`;
}

// Runs every step in order; report() updates the screen. Stops at the first problem.
export async function runKioskSetup(report: Report, onApk: (apk: ApkInfo) => void): Promise<SetupOutcome> {
  if (!KioskSetup) return { ok: false, error: 'This Super app is too old for this. Install the newest Super app.' };
  let current: StepId = 'download';
  const step = (id: StepId, note?: string) => {
    current = id;
    report(id, 'working', note);
  };
  try {
    // 1. The kiosk app file (downloaded once, then kept on this phone).
    step('download');
    const apk = await KioskSetup.prepareApk(KIOSK_APP.url, KIOSK_APP.certSha256, KIOSK_APP.packageName);
    if (!apk.ok) throw new StepError(apk.error);
    onApk(apk);
    report('download', 'done', `Hello Bheta Kiosk ${apk.versionName ?? ''} (build ${apk.versionCode})${apk.downloaded ? '' : ' · already on this phone'}`);

    // 2. The cable. The kiosk phone may ask "Allow USB debugging?" (the screen shows a hint).
    step('connect', 'Looking for the kiosk phone…');
    const c = await KioskSetup.connect();
    if (!c.ok) throw new StepError(c.error);
    const model = firstLine(await shell('getprop ro.product.model')) || 'the kiosk phone';
    report('connect', 'done', model);

    // 3. Ready for a kiosk? No accounts, and not managed by another app.
    step('check');
    const owners = await shell('dpm list-owners');
    const alreadyOurs = owners.includes(KIOSK_APP.packageName);
    if (!alreadyOurs && /device ?owner|admin=/i.test(owners)) {
      throw new StepError('Another app already manages this phone. Factory reset it first.');
    }
    const accounts = Number((await shell('dumpsys account')).match(/Accounts:\s*(\d+)/)?.[1] ?? '0');
    if (!alreadyOurs && accounts > 0) {
      throw new StepError(`The kiosk phone has ${accounts} account${accounts === 1 ? '' : 's'} on it (for example Google). ${NO_ACCOUNTS_HELP}`);
    }
    report('check', 'done', alreadyOurs ? 'Already a kiosk: the app will be updated' : 'No accounts · not managed by another app');

    // 4. Install (or update) the kiosk app. Waits until Android says it's done.
    step('install', 'Sending the app…');
    const inst = await KioskSetup.install(apk.path);
    if (!inst.ok) throw new StepError(inst.error);
    if (!inst.output.includes('Success')) {
      throw new StepError(
        inst.output.includes('UPDATE_INCOMPATIBLE')
          ? 'An older Hello Bheta Kiosk with a different signature is on this phone. Factory reset it first.'
          : `Installing failed: ${firstLine(inst.output) || 'no reason given'}.`,
      );
    }
    report('install', 'done');

    // 5. Device Owner: from now on the kiosk app can lock the phone.
    step('owner');
    if (alreadyOurs) {
      report('owner', 'done', 'Was already set');
    } else {
      const out = await shell(`dpm set-device-owner ${KIOSK_APP.admin}`);
      if (!out.includes('Success')) throw new StepError(ownerError(out));
      report('owner', 'done');
    }

    // 6. Internet: a kiosk opened without internet locks itself before it can be paired.
    step('internet');
    const ping = await shell('ping -c 1 -W 3 8.8.8.8');
    const internet = /\b1 (packets )?received/.test(ping);
    report(
      'internet',
      internet ? 'done' : 'warning',
      internet ? 'Online' : 'No internet: connect it to Wi-Fi BEFORE opening the kiosk app',
    );
    return { ok: true, model, internet };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    report(current, 'failed', error);
    return { ok: false, error };
  } finally {
    await KioskSetup.disconnect().catch(() => {});
  }
}
