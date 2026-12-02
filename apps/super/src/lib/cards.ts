// Shared pieces for the card screens (Home card taps, No card yet, Give card, Recharge).
// The card functions live in migration 20261202094442_student_cards.sql.
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { supabase } from '@/lib/supabase';
import { isEnabled, isSupported } from '@/services/cardReader';

/** What lookup_card / preview_card_change / assign_card send back. */
export type CardResult = {
  ok: boolean;
  error?: string;
  message?: string;
  status?: 'unassigned' | 'assigned' | 'blocked' | 'other_zone';
  card_uid?: string;
  student_id?: string;
  student_code?: string;
  name?: string;
  balance?: number;
  blocked_reason?: 'lost' | 'damaged';
  needs_move?: boolean;
  old_card_uid?: string; // replace: the card that gets / got blocked
  tokens_removed?: number; // assign_card / replace_card: tokens reset to 0
  resets?: { student_id: string; student_code: string; name: string; balance: number; loses_card?: boolean }[];
};

/**
 * Plain-English text for a card function's error code. `who` is the name to use when the
 * server didn't send one (e.g. the student on this screen).
 */
export function cardProblemText(r: CardResult, who?: string): string {
  switch (r.error) {
    case 'student_on_call':
      return `${r.name ?? who ?? 'The student'} is on a call. Try again after it ends.`;
    case 'card_blocked':
      return 'This card was reported lost or damaged and can’t be used. Use another card.';
    case 'other_zone':
      return 'This card belongs to another campus. Use another card.';
    case 'card_in_use':
      return r.name
        ? `This card already belongs to ${r.name} (${r.student_code}). Use another card.`
        : 'This card already belongs to another student. Use another card.';
    case 'same_card':
      return 'This is the student’s current card. Tap the NEW card.';
    case 'invalid_card':
      return 'This card can’t be read. Please tap it again.';
    default:
      // student_has_card, student_has_no_card, parents_required, invalid_parents,
      // parents_already_set, student_not_found, not_allowed, invalid_reason, not_saved…:
      // the server's own message is already plain English.
      return r.message ?? 'Something went wrong. Please try again.';
  }
}

/** Codes that are about the card itself: ask for another card. */
export const CARD_PROBLEM_CODES = ['card_in_use', 'card_blocked', 'other_zone', 'invalid_card', 'same_card', 'student_on_call'];

/** A request that failed because there's no internet (the server never answered). */
export function isOffline(error: { message?: string; code?: string } | null) {
  return !!error && !error.code && /network|fetch/i.test(error.message ?? '');
}

/** Parent contact typed on a card screen (phone: 10 digits). */
export type ParentInput = { name: string; phone: string };
export const MAX_NEW_PARENTS = 3; // the server accepts 1 to 3 with a card

export function parentsValid(list: ParentInput[]) {
  return list.length > 0 && list.every((p) => p.name.trim() !== '' && p.phone.length === 10);
}

export function parentsForServer(list: ParentInput[]) {
  return list.map((p) => ({ name: p.name.trim(), phone: p.phone }));
}

// ---- Students with no active card ("No card yet") -----------------------------
// Students of this campus (RLS decides) whose student_cards has no 'active' row.
// A student whose only card was blocked counts as "no card" too.

export type NoCardStudent = { id: string; student_code: string; full_name: string; balance: number };

export async function countNoCardStudents() {
  const { count, error } = await supabase
    .from('students')
    .select('id, student_cards(id)', { count: 'exact', head: true })
    .is('deleted_at', null)
    .eq('student_cards.status', 'active')
    .is('student_cards', null);
  return { count: count ?? 0, error };
}

/** Up to `limit` students without a card; `search` is already cleaned to [A-Za-z0-9 -]. */
export async function listNoCardStudents(search: string, limit = 50) {
  let query = supabase
    .from('students')
    .select('id, student_code, full_name, balance, student_cards(id)')
    .is('deleted_at', null)
    .eq('student_cards.status', 'active')
    .is('student_cards', null)
    .order('student_code')
    .limit(limit);
  if (search) query = query.or(`student_code.ilike.%${search}%,full_name.ilike.%${search}%`);
  const { data, error } = await query;
  return { rows: (data ?? []) as unknown as NoCardStudent[], error };
}

/** Is the phone's NFC usable? Checked again when the user comes back from the settings. */
export function useNfcState() {
  const [state, setState] = useState<'checking' | 'ready' | 'off' | 'unsupported'>('checking');
  const check = useCallback(async () => {
    if (!(await isSupported())) return setState('unsupported');
    setState((await isEnabled()) ? 'ready' : 'off');
  }, []);
  useFocusEffect(
    useCallback(() => {
      check();
      const sub = AppState.addEventListener('change', (s) => s === 'active' && check());
      return () => sub.remove();
    }, [check]),
  );
  return state;
}
