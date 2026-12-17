// Zones: one shared Admin-app login per zone team (Zone ID + 6-digit PIN).
// Only super users can see or change a zone's PIN (server functions super_*).
import { supabase } from './supabase';

export type Zone = {
  id: string;
  login_id: string;
  name: string;
  is_active: boolean; // false = blocked
  pin_set: boolean;
  pin_set_at: string | null;
  locked_until: string | null; // locked after 5 wrong PINs
  kiosks: number;
  students: number; // students in this zone (not deleted)
  created_at: string;
};

export async function listZones(): Promise<{ zones: Zone[] | null; error: string | null }> {
  const { data, error } = await supabase.rpc('super_list_zones');
  if (error) return { zones: null, error: error.message };
  return { zones: (data ?? []) as Zone[], error: null };
}

// A random 6-digit PIN (the super user can also type their own).
export function randomPin() {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  if (c?.getRandomValues) {
    const a = new Uint32Array(1);
    c.getRandomValues(a);
    return String(a[0] % 1000000).padStart(6, '0');
  }
  return String(Math.floor(Math.random() * 1000000)).padStart(6, '0');
}

// Zone IDs: capital letters, numbers and dashes only (spaces become dashes on the server).
export function cleanZoneId(t: string) {
  return t.toUpperCase().replace(/[^A-Z0-9 -]/g, '').slice(0, 20);
}

// Campus codes (2026-12-17): 3 letters + 2 numbers from 01 to 99, e.g. MYP01. Roll numbers
// start with them, so the server never lets a code change. Same rule as is_campus_code().
export function isCampusCode(t: string) {
  return /^[A-Z]{3}(0[1-9]|[1-9][0-9])$/.test(t);
}

// The error text an Edge Function sent back (e.g. "Zone ID ZONE-02 is already used").
export async function functionError(error: unknown, fallback: string) {
  try {
    const body = await (error as { context?: Response }).context?.json();
    if (body?.error) return body.error as string;
  } catch {}
  return fallback;
}

export function when(iso: string) {
  return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
