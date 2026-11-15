// Shapes of the rows we read from the database.

export type Student = {
  id: string;
  student_code: string;
  full_name: string;
  balance: number;
  is_blocked: boolean;
  blocked_reason: string | null;
  created_at: string;
};

export type Contact = {
  id: string;
  student_id: string;
  slot: 1 | 2 | 3;
  contact_name: string;
  phone: string; // stored as +91XXXXXXXXXX
};

// "+919876543210" → "98765 43210" for display
export function prettyPhone(phone: string) {
  const d = phone.replace(/^\+91/, '');
  return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : phone;
}

// Balances can be x.5 (audio is 1.5 tokens/minute). Show "48.5" or "150".
export function prettyTokens(n: number | string) {
  const v = Number(n);
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}
