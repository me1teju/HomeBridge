// Daily recharge limits per campus (2026-12-07). The rules live on the server
// (migration 20261207085752_recharge_limits.sql); this file only reads and calls them.
//   notify_at: a campus reaching this many tokens today → alert on Super Home.
//   stop_at:   a recharge that would go above it is refused until a super user allows more
//              (then no cap for that campus for the rest of the day).
// Super users' own recharges don't count and are never refused. Undone recharges don't count.
// "Today" is India time, midnight to midnight.
import { supabase } from './supabase';

export type RechargeLimits = {
  notify_at: number;
  stop_at: number;
  updated_at: string;
  updated_by_name: string | null;
};

export type LimitAlert = {
  id: number;
  zone_id: string;
  zone_login_id: string | null;
  zone_name: string;
  day: string; // yyyy-mm-dd, India date
  kind: 'notify' | 'stopped';
  limit_value: number;
  total_today: number;
  refused_count: number;
  last_refused_amount: number | null;
  created_at: string;
  updated_at: string;
  unlocked_at: string | null;
  unlocked_by_name: string | null;
  dismissed_at: string | null;
};

export type LimitChange = {
  id: number;
  old_notify: number;
  old_stop: number;
  new_notify: number;
  new_stop: number;
  staff_name: string;
  created_at: string;
};

export type CampusToday = {
  total: number;
  notify_at: number;
  stop_at: number;
  stopped_alert: LimitAlert | null;
};

export const tokens = (n: number) => Number(n).toLocaleString('en-IN');

export async function loadLimits() {
  const { data, error } = await supabase
    .from('recharge_limits')
    .select('notify_at, stop_at, updated_at, updated_by_name')
    .maybeSingle();
  return { limits: (data as RechargeLimits | null) ?? null, error: error?.message ?? null };
}

export async function loadOpenAlerts() {
  const { data, error } = await supabase.rpc('super_open_recharge_alerts');
  return { alerts: (data ?? []) as LimitAlert[], error: error?.message ?? null };
}

export async function loadLimitChanges() {
  const { data, error } = await supabase
    .from('recharge_limit_changes')
    .select('id, old_notify, old_stop, new_notify, new_stop, staff_name, created_at')
    .order('created_at', { ascending: false })
    .limit(10);
  return { changes: (data ?? []) as LimitChange[], error: error?.message ?? null };
}

export async function saveLimits(notifyAt: number, stopAt: number) {
  const { error } = await supabase.rpc('super_set_recharge_limits', { p_notify_at: notifyAt, p_stop_at: stopAt });
  return error?.message ?? null;
}

export async function unlockCampus(alertId: number) {
  const { error } = await supabase.rpc('super_unlock_campus_recharges', { p_alert_id: alertId });
  return error?.message ?? null;
}

export async function dismissAlert(alertId: number) {
  const { error } = await supabase.rpc('super_dismiss_recharge_alert', { p_alert_id: alertId });
  return error?.message ?? null;
}

export async function loadCampusToday(zoneId: string) {
  const { data, error } = await supabase.rpc('super_campus_recharge_today', { p_zone_id: zoneId });
  return { today: (data as CampusToday | null) ?? null, error: error?.message ?? null };
}

// One line describing an alert, e.g. "ZONE-01 · Main campus: paused at 10,000 (3 refused tries)".
export function alertText(a: LimitAlert) {
  const who = `${a.zone_login_id ?? '?'} · ${a.zone_name}`;
  if (a.kind === 'stopped') {
    if (a.unlocked_at) return `${who}: allowed more by ${a.unlocked_by_name ?? 'a super user'}`;
    const tries = a.refused_count === 1 ? '1 refused recharge' : `${a.refused_count} refused recharges`;
    return `${who}: recharges paused at ${tokens(a.limit_value)} tokens today (${tries})`;
  }
  return `${who}: reached ${tokens(a.total_today)} tokens ${dayText(a.day)} (alert at ${tokens(a.limit_value)})`;
}

// "today", or "on 5 Dec" for an earlier day.
export function dayText(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  const today = new Date();
  if (y === today.getFullYear() && m === today.getMonth() + 1 && d === today.getDate()) return 'today';
  return 'on ' + new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}
