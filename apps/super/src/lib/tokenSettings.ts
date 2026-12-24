// Token settings (2026-12-07): call prices, the Free calls switch and the parent contact fee,
// the same for every campus. The rules live on the server (backend/migrations); this file only
// reads and calls them. Only super users can read or change them (and every change is logged).
//   video_rate / audio_rate: tokens a minute, 0 to 100, one decimal; 0 = free. The price is fixed
//     when a call starts, so a change only affects new calls.
//   calls_free: every call costs nothing (the prices are kept for when it is switched off).
//   contact_fee_on / contact_fee: adding a contact or changing its number costs the fee (1 to 1000).
import { api } from './api';

export type TokenSettings = {
  video_rate: number;
  audio_rate: number;
  calls_free: boolean;
  contact_fee_on: boolean;
  contact_fee: number;
  updated_at: string;
  updated_by_name: string | null;
};

export type SettingChange = {
  id: number;
  setting: 'video_rate' | 'audio_rate' | 'calls_free' | 'contact_fee_on' | 'contact_fee';
  old_value: string;
  new_value: string;
  staff_name: string;
  created_at: string;
};

export async function loadTokenSettings() {
  const { data: s, error } = await api.super.tokenSettings<TokenSettings | null>();
  return {
    settings: s ? { ...s, video_rate: Number(s.video_rate), audio_rate: Number(s.audio_rate) } : null,
    error: error?.message ?? null,
  };
}

export async function loadSettingChanges() {
  const { data, error } = await api.super.tokenSettingChanges<SettingChange[]>(); // latest 10
  return { changes: data ?? [], error: error?.message ?? null };
}

export async function saveCallPrices(video: number, audio: number, free: boolean) {
  const { error } = await api.super.setCallPrices(video, audio, free);
  return error?.message ?? null;
}

export async function saveContactFee(on: boolean, fee: number) {
  const { error } = await api.super.setContactFee(on, fee);
  return error?.message ?? null;
}

// A price typed by a person: 0 to 100 with at most one decimal ("2.5"), else null.
export function parsePrice(text: string): number | null {
  if (!/^\d{1,3}(\.\d)?$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= 0 && n <= 100 ? n : null;
}

// "2.5" / "2" (no trailing .0)
export const priceText = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

// One line for the change log, e.g. "Video price 2.5 → 3".
export function changeText(c: SettingChange) {
  const onOff = (v: string) => (v === 'true' ? 'on' : 'off');
  switch (c.setting) {
    case 'video_rate':
      return `Video price ${c.old_value} → ${c.new_value} tokens/min`;
    case 'audio_rate':
      return `Audio price ${c.old_value} → ${c.new_value} tokens/min`;
    case 'calls_free':
      return `Free calls ${onOff(c.old_value)} → ${onOff(c.new_value)}`;
    case 'contact_fee_on':
      return `Contact fee ${onOff(c.old_value)} → ${onOff(c.new_value)}`;
    case 'contact_fee':
      return `Contact fee ${c.old_value} → ${c.new_value} tokens`;
  }
}
