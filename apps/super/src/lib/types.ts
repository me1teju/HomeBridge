// Shapes of the rows we read from the database.

export type Student = {
  id: string;
  student_code: string;
  full_name: string;
  balance: number;
  is_blocked: boolean;
  blocked_reason: string | null;
  created_at: string;
  zone_id?: string | null; // the student's zone (read only on the student page)
};

export type Contact = {
  id: string;
  student_id: string;
  slot: 1 | 2 | 3 | 4 | 5;
  contact_name: string;
  phone: string; // stored as +91XXXXXXXXXX
};

// "+919876543210" → "98765 43210" for display
export function prettyPhone(phone: string) {
  const d = phone.replace(/^\+91/, '');
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : phone;
}

// Balances can be x.5 (video is 2.5 tokens/minute). Show "48.5" or "150".
export function prettyTokens(n: number | string) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

// Adding a contact costs this many tokens. Must match c_fee in set_student_contact().
export const CONTACT_FEE = 50;

export type ContactFee = {
  id: number;
  student_id: string;
  student_code: string;
  slot: number;
  contact_name: string;
  phone: string;
  staff_name: string;
  amount: number;
  new_balance: number;
  created_at: string;
  corrects_fee_id: number | null; // set = a free number fix (amount 0) of that fee
  previous_contact_name: string | null; // the contact this one replaced (null = slot was empty)
  previous_phone: string | null;
  contact_fee_reversals: { id: number; staff_name: string; created_at: string } | { id: number; staff_name: string; created_at: string }[] | null;
};

// PostgREST returns a one-to-one link as an object or a one-item list: get the undo row, if any.
export function feeReversal(f: ContactFee) {
  const r = f.contact_fee_reversals;
  return Array.isArray(r) ? (r[0] ?? null) : r;
}
