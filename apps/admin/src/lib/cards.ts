// Shared pieces for the card screens (Home card taps, Add student, student page, Recharge).
// The card functions live in migrations 20261202094442_student_cards.sql and
// 20261217170444_roll_number_cards.sql (add_student_with_card, block_card, unblock_card).
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { AppState } from 'react-native';
import { supabase } from '@/lib/supabase';
import { isEnabled, isSupported } from '@/services/cardReader';

/** What lookup_card / add_student_with_card / block_card / unblock_card send back. */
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
      return 'This card is blocked and can’t be given to a new student. Use a new card.';
    case 'other_zone':
      return 'This card belongs to another campus. Use another card.';
    case 'card_in_use':
      return r.name
        ? `This card already belongs to ${r.name} (${r.student_code}). Use a new card.`
        : r.message ?? 'This card already belongs to another student. Use a new card.';
    case 'invalid_card':
      return 'This card can’t be read. Please tap it again.';
    default:
      // parents_required, invalid_parents, name_required, campus_required, old_campus_id,
      // recharge_needed, student_not_found, already_blocked, not_allowed, not_saved…:
      // the server's own message is already plain English.
      return r.message ?? 'Something went wrong. Please try again.';
  }
}

/** A request that failed because there's no internet (the server never answered). */
export function isOffline(error: { message?: string; code?: string } | null) {
  return !!error && !error.code && /network|fetch/i.test(error.message ?? '');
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
