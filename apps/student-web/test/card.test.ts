import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNfc, createWedge } from '../src/lib/cardInput.ts';

/** Types `text` then Enter, `gap` ms between keys, and returns what the reader made of it. */
function type(text: string, gap: number) {
  const cards: string[] = [];
  const unreadable: number[] = [];
  const key = createWedge({ onCard: (uid) => cards.push(uid), onUnreadable: () => unreadable.push(1) });
  let at = 5000;
  for (const char of text) key(char, (at += gap));
  const swallowed = key('Enter', (at += gap));
  return { cards, unreadable: unreadable.length, swallowed };
}

test('a USB reader typing a card number fast is a card', () => {
  assert.deepEqual(type('f1929821', 8), { cards: ['F1929821'], unreadable: 0, swallowed: true });
  assert.deepEqual(type('04A2B3C4D5E6F7', 8).cards, ['04A2B3C4D5E6F7']);
  assert.deepEqual(type('f1:92:98:21', 8).cards, ['F1929821']);
});

test('shift between the letters does not break the number', () => {
  const cards: string[] = [];
  const key = createWedge({ onCard: (uid) => cards.push(uid) });
  let at = 0;
  for (const k of ['Shift', 'F', '1', 'Shift', 'A', '9', '8', '2', '1', '0', 'Enter']) key(k, (at += 5));
  assert.deepEqual(cards, ['F1A98210']);
});

test('a person typing is never a card', () => {
  const { cards, unreadable, swallowed } = type('F1929821', 180);
  assert.deepEqual([cards, unreadable, swallowed], [[], 0, false]);
});

test('a fast burst that is not a card number says so', () => {
  // A reader set to decimal output, and a scanner typing a roll number.
  assert.deepEqual(type('4052914209', 8), { cards: [], unreadable: 1, swallowed: true });
  assert.deepEqual(type('MYP01260001', 8).cards, []);
});

test('a WebNFC card held on the reader counts once', async () => {
  let reading: ((event: { serialNumber: string }) => void) | undefined;
  class Reader {
    set onreading(f: (event: { serialNumber: string }) => void) {
      reading = f;
    }
    scan = () => Promise.resolve();
  }
  const cards: string[] = [];
  let time = 0;
  const nfc = createNfc(Reader, { onCard: (uid) => cards.push(uid) }, () => time);
  await nfc.start();
  for (const at of [0, 400, 900, 5000]) {
    time = at;
    reading!({ serialNumber: 'f1:92:98:21' });
  }
  assert.deepEqual(cards, ['F1929821', 'F1929821']);
});
