// Card numbers (UIDs) in one shape everywhere: capital hex, no separators, e.g. "F1929821".
// Same rules as the server's normalize_card_uid() and the student_cards.card_uid check.
// No imports on purpose: plain Node runs the tests in tests/cardUid.test.mjs.

/** 4-byte or 7-byte UIDs, the only kinds the server stores. */
export const UID_PATTERN = /^[0-9A-F]{8}([0-9A-F]{6})?$/;

/** Card bytes → "F1929821". */
export function bytesToUid(bytes: ArrayLike<number>): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] & 0xff).toString(16).padStart(2, '0');
  }
  return out.toUpperCase();
}

/** "f1:92:98 21" → "F1929821" (removes spaces and colons, capitalises). */
export function normalizeUid(input: string): string {
  return (input ?? '').replace(/[\s:]/g, '').toUpperCase();
}

/** Is this a card number the system can store? */
export function isValidUid(uid: string): boolean {
  return UID_PATTERN.test(uid);
}
