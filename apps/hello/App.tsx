import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

// These come from apps/hello/.env (never hard-code keys here).
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

type Status = 'checking' | 'ok' | 'error';

export default function App() {
  const [status, setStatus] = useState<Status>('checking');
  const [detail, setDetail] = useState('');

  async function checkServer() {
    setStatus('checking');
    setDetail('');
    if (!SUPABASE_URL || !SUPABASE_KEY) {
      setStatus('error');
      setDetail('Supabase URL or key is missing from .env');
      return;
    }
    try {
      // Supabase's "are you alive?" address. Needs only the public key.
      const res = await fetch(`${SUPABASE_URL}/auth/v1/health`, {
        headers: { apikey: SUPABASE_KEY },
      });
      if (res.ok) {
        setStatus('ok');
        setDetail(SUPABASE_URL.replace('https://', ''));
      } else {
        setStatus('error');
        setDetail(`Server answered with code ${res.status}`);
      }
    } catch (e) {
      setStatus('error');
      setDetail('Could not reach the server. Check the internet connection.');
    }
  }

  useEffect(() => {
    checkServer();
  }, []);

  const badge = {
    checking: { text: 'Checking server…', color: '#8a8a8a' },
    ok: { text: 'Server connected', color: '#1f9d55' },
    error: { text: 'Server not reachable', color: '#d64545' },
  }[status];

  return (
    <View style={styles.container}>
      <Text style={styles.title}>HomeBridge</Text>
      <Text style={styles.subtitle}>Phase 1 test app</Text>

      <View style={[styles.badge, { backgroundColor: badge.color }]}>
        <Text style={styles.badgeText}>{badge.text}</Text>
      </View>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}

      <Pressable style={styles.button} onPress={checkServer}>
        <Text style={styles.buttonText}>Check again</Text>
      </Pressable>

      <Text style={styles.platform}>Running on: {Platform.OS}</Text>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f6f7f9',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  title: { fontSize: 36, fontWeight: '700', color: '#1b2a41' },
  subtitle: { fontSize: 16, color: '#5b6b80', marginTop: 4, marginBottom: 32 },
  badge: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 999 },
  badgeText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  detail: { marginTop: 10, color: '#5b6b80', textAlign: 'center' },
  button: {
    marginTop: 28,
    backgroundColor: '#1b2a41',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
  },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  platform: { position: 'absolute', bottom: 24, color: '#9aa5b4', fontSize: 12 },
});
