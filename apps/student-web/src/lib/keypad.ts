// The on-screen keys for typing a student ID on a touch screen.
export const KEY_ROWS = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
const MAX_LENGTH = 20;

export function pressKey(code: string, key: string): string {
  if (key === 'back') return code.slice(0, -1);
  return code.length < MAX_LENGTH ? code + key : code;
}
