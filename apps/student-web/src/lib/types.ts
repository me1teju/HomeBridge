// What the server sends a kiosk. Field names are the server's.
export type LoginMode = 'id' | 'card' | 'id_or_card';

export type Prices = { video: number; audio: number; free: boolean };
export type Contact = { slot: 1 | 2 | 3 | 4 | 5; name: string; phone?: string };
export type Notice = {
  id: number;
  kind: 'call_me';
  slot: number | null;
  contact_name: string | null;
  created_at: string;
  read: boolean;
};
export type StudentView = {
  student: { code: string; name: string; balance: number };
  prices?: Prices;
  contacts: Contact[];
  notifications: Notice[]; // all of the last 7 days
  unread: number;
};

export type Participant = {
  slot: number;
  name: string;
  state: 'ringing' | 'in_call' | 'left' | 'missed' | 'declined';
  /** Their phone is on another call: it rings quietly there. */
  on_other_call?: boolean;
  invited_at: string;
};
export type CallStatus = {
  status: 'ringing' | 'connected' | 'ended' | 'missed' | 'failed';
  end_reason: string | null;
  ended_by: string | null;
  server_now: string;
  connected_at: string | null;
  ended_at: string | null;
  minutes_charged: number;
  tokens_charged: number;
  rate: number; // tokens a minute now (all family members together)
  base_rate?: number; // tokens a minute for one
  balance: number;
  paid_until: string | null;
  can_pay_next_minute: boolean;
  participants: Participant[];
};
