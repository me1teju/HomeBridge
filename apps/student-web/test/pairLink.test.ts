import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairFromLink, takePairCode } from '../src/lib/pairLink.ts';

function fakeKiosk(state: 'unpaired' | 'ready', refusal: string | null = null) {
  const paired: string[] = [];
  return {
    paired,
    refresh: async () => {},
    state: () => ({ status: { state } }),
    pair: async (code: string) => (paired.push(code), refusal),
  };
}

test('only an 8-digit code in the link counts', () => {
  assert.equal(takePairCode('#pair=12345678'), '12345678');
  for (const hash of ['', '#', '#pair=1234', '#pair=123456789', '#pair=abcdefgh', '#other=12345678'])
    assert.equal(takePairCode(hash), null, hash);
});

test('a new computer registers itself from the setup link', async () => {
  const kiosk = fakeKiosk('unpaired');
  assert.equal(await pairFromLink('#pair=12345678', kiosk), null);
  assert.deepEqual(kiosk.paired, ['12345678']);
});

test('a kiosk that is already set up ignores the link', async () => {
  const kiosk = fakeKiosk('ready');
  await pairFromLink('#pair=12345678', kiosk);
  assert.deepEqual(kiosk.paired, []);
});

test('a refused code is reported, so the setup screen can show it', async () => {
  const kiosk = fakeKiosk('unpaired', 'Wrong or expired code.');
  assert.equal(await pairFromLink('#pair=12345678', kiosk), 'Wrong or expired code.');
});
