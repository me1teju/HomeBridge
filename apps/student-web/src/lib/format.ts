import type { Notice, Prices } from './types.ts';

/** Balances can be x.5 (2.5 tokens a minute). */
export function prettyTokens(n: number | string) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function isFree(p: Prices) {
  return p.free || (Number(p.video) === 0 && Number(p.audio) === 0);
}

export function priceLine(p: Prices) {
  if (isFree(p)) return 'Calls are free right now';
  const one = (label: string, n: number) => `${label}: ${n === 0 ? 'free' : `${prettyTokens(n)} tokens/min`}`;
  return `${one('Video call', Number(p.video))} · ${one('Audio call', Number(p.audio))}`;
}

/** "+919876543210" → "98765 43210" */
export function prettyPhone(phone: string) {
  const d = phone.replace(/^\+91/, '');
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : phone;
}

export function ago(iso: string, now: number) {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export function noticeText(n: Notice) {
  const who = n.contact_name ?? (n.slot ? `Contact ${n.slot}` : 'Your family');
  const slot = n.contact_name && n.slot ? ` (Contact ${n.slot})` : '';
  return `${who}${slot} wants to speak with you`;
}
