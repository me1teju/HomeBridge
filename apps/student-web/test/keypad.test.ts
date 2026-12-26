import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pressKey } from '../src/lib/keypad.ts';

test('keys add to the student ID and backspace takes one away', () => {
  assert.equal(pressKey('', 'M'), 'M');
  assert.equal(pressKey('MYP0', '1'), 'MYP01');
  assert.equal(pressKey('MYP01', 'back'), 'MYP0');
  assert.equal(pressKey('', 'back'), '');
});

test('the ID stops at 20 characters', () => {
  assert.equal(pressKey('A'.repeat(20), 'B'), 'A'.repeat(20));
});
