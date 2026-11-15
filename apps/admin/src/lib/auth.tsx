import { createContext, useContext, useState, type ReactNode } from 'react';
import { supabase } from './supabase';

export type Staff = {
  id: string;
  full_name: string;
  role: 'admin' | 'operator';
};

type AuthState = {
  staff: Staff | null;
  signIn: (email: string, password: string) => Promise<string | null>; // returns an error message, or null if OK
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [staff, setStaff] = useState<Staff | null>(null);

  async function signIn(email: string, password: string) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error || !data.user) {
      return 'Wrong email or password.';
    }

    // Logging in isn't enough: the account must also be an active admin or operator.
    const { data: row } = await supabase
      .from('staff')
      .select('id, full_name, role, is_active')
      .eq('id', data.user.id)
      .maybeSingle();

    if (!row || !row.is_active) {
      await supabase.auth.signOut();
      return 'This account is not an active admin or operator.';
    }

    setStaff({ id: row.id, full_name: row.full_name, role: row.role });
    return null;
  }

  async function signOut() {
    await supabase.auth.signOut();
    setStaff(null);
  }

  return <AuthContext.Provider value={{ staff, signIn, signOut }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
