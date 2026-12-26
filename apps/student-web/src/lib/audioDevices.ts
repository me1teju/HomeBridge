// A plugged-in handset (3.5 mm or USB) or the loudspeaker. Browsers only tell
// us device names, so a handset is recognised by its name.
const HANDSET = /head(set|phone)|hand ?set|ear ?(phone|piece)|usb/i;

type Device = { deviceId: string; label: string; kind: string };

export function pickOutputs(devices: Device[]) {
  // "default" and "communications" are aliases of another entry.
  const outputs = devices.filter(
    (d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications',
  );
  const handset = outputs.find((d) => HANDSET.test(d.label))?.deviceId ?? null;
  const speaker = outputs.find((d) => d.deviceId !== handset)?.deviceId ?? 'default';
  return { handset, speaker };
}

export const canChooseOutput = () =>
  typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
