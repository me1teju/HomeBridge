import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ago, clock, noticeText, priceLine, prettyPhone, prettyTokens } from '../src/lib/format.ts';

test('tokens show one decimal only when there is a half', () => {
  assert.equal(prettyTokens(50), '50');
  assert.equal(prettyTokens('2.5'), '2.5');
  assert.equal(prettyTokens('100.0'), '100');
});

test('clock is minutes and seconds, never negative', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(75.9), '1:15');
  assert.equal(clock(-3), '0:00');
});

test('the price line', () => {
  assert.equal(
    priceLine({ video: 2.5, audio: 2, free: false }),
    'Video call: 2.5 tokens/min · Audio call: 2 tokens/min',
  );
  assert.equal(priceLine({ video: 3, audio: 0, free: false }), 'Video call: 3 tokens/min · Audio call: free');
  assert.equal(priceLine({ video: 2.5, audio: 2, free: true }), 'Calls are free right now');
  assert.equal(priceLine({ video: 0, audio: 0, free: false }), 'Calls are free right now');
});

test('phone numbers and message ages', () => {
  assert.equal(prettyPhone('+919876543210'), '98765 43210');
  assert.equal(prettyPhone('+15550100'), '+15550100');
  const now = Date.parse('2026-12-25T12:00:00Z');
  assert.equal(ago('2026-12-25T11:59:50Z', now), 'just now');
  assert.equal(ago('2026-12-25T11:55:00Z', now), '5 min ago');
  assert.equal(ago('2026-12-25T09:00:00Z', now), '3 h ago');
  assert.equal(ago('2026-12-23T12:00:00Z', now), '2 days ago');
});

test('message text names the contact', () => {
  const base = { id: 1, kind: 'call_me' as const, created_at: '', read: false };
  assert.equal(noticeText({ ...base, slot: 2, contact_name: 'Amma' }), 'Amma (Contact 2) wants to speak with you');
  assert.equal(noticeText({ ...base, slot: 3, contact_name: null }), 'Contact 3 wants to speak with you');
  assert.equal(noticeText({ ...base, slot: null, contact_name: null }), 'Your family wants to speak with you');
});
