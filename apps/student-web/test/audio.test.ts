import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickOutputs } from '../src/lib/audioDevices.ts';

const out = (deviceId: string, label: string) => ({ deviceId, label, kind: 'audiooutput' });

test('a plugged-in handset and the loudspeaker are told apart', () => {
  assert.deepEqual(
    pickOutputs([out('default', 'Default - Speakers'), out('a', 'Built-in Speakers'), out('b', 'USB Audio Handset')]),
    { handset: 'b', speaker: 'a' },
  );
  assert.deepEqual(pickOutputs([out('a', 'Speakers'), out('b', 'Headphones (3.5mm)')]).handset, 'b');
});

test('without a handset there is nothing to switch to', () => {
  assert.equal(pickOutputs([out('default', 'Default - Speakers'), out('a', 'Speakers')]).handset, null);
  assert.equal(pickOutputs([{ deviceId: 'm', label: 'USB Microphone', kind: 'audioinput' }]).handset, null);
});
