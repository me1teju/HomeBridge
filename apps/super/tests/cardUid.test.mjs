// Card number (UID) formatting. Uses Node's built-in test runner (no extra packages).
// Run in apps/admin:  npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytesToUid, isValidUid, normalizeUid } from '../src/services/cardUid.ts';

test('bytes → capital hex with no separators', () => {
  assert.equal(bytesToUid([0xf1, 0x92, 0x98, 0x21]), 'F1929821');
  assert.equal(bytesToUid(new Uint8Array([0xf1, 0x92, 0x98, 0x21])), 'F1929821');
});

test('small bytes keep their leading zero', () => {
  assert.equal(bytesToUid([0x04, 0x0a, 0x00, 0x01]), '040A0001');
});

test('7-byte UID', () => {
  assert.equal(bytesToUid([0x04, 0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6]), '04A1B2C3D4E5F6');
});

test('spaces, colons and lowercase all become the same value', () => {
  for (const input of ['F1929821', 'f1929821', 'F1:92:98:21', 'f1:92:98:21', 'F1 92 98 21', ' f1 92:98 21 ', 'F1929821\n']) {
    assert.equal(normalizeUid(input), 'F1929821', `input ${JSON.stringify(input)}`);
  }
});

test('the same card gives the same value as bytes or typed', () => {
  assert.equal(normalizeUid('f1:92:98:21'), bytesToUid([0xf1, 0x92, 0x98, 0x21]));
});

test('only 4-byte and 7-byte capital hex is valid', () => {
  assert.ok(isValidUid('F1929821'));
  assert.ok(isValidUid('04A1B2C3D4E5F6'));
  assert.ok(!isValidUid('f1929821'), 'lowercase is not stored');
  assert.ok(!isValidUid('F1:92:98:21'), 'separators are not stored');
  assert.ok(!isValidUid('F19298'), 'too short');
  assert.ok(!isValidUid('F1929821AB'), '5 bytes');
  assert.ok(!isValidUid('G1929821'), 'not hex');
  assert.ok(!isValidUid(''));
});
