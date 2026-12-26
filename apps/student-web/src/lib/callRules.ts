// What the call screen says, from what the server says.
import { clock, prettyTokens } from './format.ts';
import type { CallStatus, Contact, Participant } from './types.ts';

export const RING_SECONDS = 45; // same as the server's: missed after 45 s
export const MAX_FAMILY_IN_CALL = 3; // same as the server's
export const LOW_BALANCE = 20;

const END_TEXT: Record<string, string> = {
  hung_up: 'Call ended',
  parent_left: '{name} ended the call',
  no_answer: 'No answer',
  declined: '{name} is busy right now',
  no_balance: 'Call ended: no tokens left',
  session_ended: 'Call ended: you were logged out',
  replaced: 'Call ended',
  room_finished: 'Call ended',
};
/** Endings the student caused: they know why, so leave the end screen at once. */
const STUDENT_ENDED = ['hung_up', 'replaced', 'room_finished'];

export const STATE_TEXT: Record<Participant['state'], string> = {
  ringing: 'ringing…',
  in_call: 'in call',
  left: 'left',
  missed: 'no answer',
  declined: 'busy',
};

export type Lost = { names: string[]; at: number } | null;

export function endView(status: CallStatus, { contactName, lost, now }: { contactName: string; lost: Lost; now: number }) {
  // The connection dropped shortly before the end: they didn't hang up.
  const dropped = status.end_reason === 'parent_left' && !!lost?.names.length && now - lost.at < 40_000;
  const talked =
    status.connected_at && status.ended_at
      ? (new Date(status.ended_at).getTime() - new Date(status.connected_at).getTime()) / 1000
      : 0;
  return {
    title: dropped
      ? `${lost!.names.join(' and ')}'s connection was lost`
      : (END_TEXT[status.end_reason ?? ''] ?? 'Call ended').replace('{name}', status.ended_by ?? contactName),
    detail: status.connected_at
      ? `You talked for ${clock(talked)} · ${prettyTokens(status.tokens_charged)} tokens used`
      : 'No tokens used.',
    balance: `Balance: ${prettyTokens(status.balance)} tokens`,
    studentEnded: !status.end_reason || STUDENT_ENDED.includes(status.end_reason),
  };
}

export function peopleView(people: Participant[], contacts: Contact[]) {
  const busy = people.filter((p) => p.state === 'ringing' || p.state === 'in_call').map((p) => p.slot);
  const full = busy.length >= MAX_FAMILY_IN_CALL;
  return {
    people,
    conference: people.length > 1,
    full,
    addable: full ? [] : contacts.filter((c) => !busy.includes(c.slot)),
  };
}
