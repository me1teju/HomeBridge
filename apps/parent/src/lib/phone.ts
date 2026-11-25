// Mobile number boxes: digits only, at most 10.
// A pasted "+91 98765 43210" or "098765 43210" keeps its last 10 digits.
export function tenDigits(text: string) {
  const d = text.replace(/\D/g, '');
  if (d.length >= 12 && d.startsWith('91')) return d.slice(-10);
  if (d.length === 11 && d.startsWith('0')) return d.slice(-10);
  return d.slice(0, 10);
}
