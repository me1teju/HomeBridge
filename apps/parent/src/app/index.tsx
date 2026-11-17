import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Message } from '@/components/ui';
import { useAuth, type Student } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import {
  CALLS_SUPPORTED,
  answeredHere,
  areNotificationsOn,
  canRingFullScreen,
  isBatteryDone,
  openBatterySettings,
  openFullScreenSettings,
  openNotificationSettings,
} from '@/lib/incoming';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';

// Home: the linked student(s), "Call me", and the calls of the last 7 days.
export default function HomeScreen() {
  const { home, refresh, signOut } = useAuth();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);

  // Recent calls (last 7 days), fetched by the server for this parent only.
  const [calls, setCalls] = useState<RecentCall[] | null>(null);
  const loadCalls = useCallback(async () => {
    const { data } = await supabase.rpc('parent_recent_calls');
    if (data) setCalls(data as RecentCall[]);
  }, []);

  // Fresh details and call list every time this screen is shown (e.g. after a call).
  useFocusEffect(
    useCallback(() => {
      refresh();
      loadCalls();
    }, [refresh, loadCalls]),
  );

  // Backup to the ringing: while the app is open, show calls that are ringing for me.
  const [ringing, setRinging] = useState<Ringing[]>([]);
  useEffect(() => {
    if (!home) return;
    const check = async () => {
      const { data } = await supabase.rpc('parent_ringing_calls');
      // Leave out a call this phone is already in (it would look like it's ringing again).
      setRinging(((data ?? []) as Ringing[]).filter((r) => !answeredHere(r.call_id)));
    };
    check();
    const t = setInterval(check, 4000);
    return () => clearInterval(t);
  }, [home]);

  if (!home) return null;
  const students = home.students;
  const selected = students.find((s) => s.student_id === selectedId) ?? students[0];

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={async () => {
              setPulling(true);
              await Promise.all([refresh(), loadCalls()]);
              setPulling(false);
            }}
          />
        }>
        {/* Header */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hello}>Hello, {home.parent.name}</Text>
            <Text style={styles.sub}>{home.parent.phone.replace(/^\+91/, '+91 ')}</Text>
          </View>
          <Pressable onPress={() => router.push('/notifications')} style={styles.bell}>
            <MaterialIcons name="notifications-none" size={26} color={colors.primary} />
            {home.unread > 0 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{home.unread > 9 ? '9+' : home.unread}</Text>
              </View>
            ) : null}
          </Pressable>
        </View>

        {CALLS_SUPPORTED ? <CallSetupCard /> : null}

        {ringing.map((r) => (
          <IncomingCard key={r.call_id} call={r} onDone={() => setRinging((l) => l.filter((x) => x.call_id !== r.call_id))} />
        ))}

        {students.length === 0 ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>No student linked yet</Text>
            <Text style={styles.sub}>
              Ask the college operator to add your mobile number ({home.parent.phone.replace(/^\+91/, '')}) as a
              contact for your child. It will show up here by itself.
            </Text>
          </View>
        ) : (
          <>
            {/* Pick a student (only shown when there's more than one) */}
            {students.length > 1 ? (
              <View style={styles.tabs}>
                {students.map((s) => (
                  <Pressable
                    key={s.student_id}
                    onPress={() => setSelectedId(s.student_id)}
                    style={[styles.tab, selected.student_id === s.student_id && styles.tabOn]}>
                    <Text style={[styles.tabText, selected.student_id === s.student_id && styles.tabTextOn]}>
                      {s.name}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            <StudentCard student={selected} />
          </>
        )}

        <RecentCalls calls={calls} />

        <Pressable
          style={styles.logout}
          onPress={async () => {
            if (await confirm('Log out?', 'You will not get calls on this phone until you log in again.', 'Log out'))
              signOut();
          }}>
          <Text style={styles.logoutText}>Log out</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

// One-time setup so calls ring and open the app (Android settings).
// (Each step only shows when this phone needs it.)
function CallSetupCard() {
  const [account, setAccount] = useState(true); // ringing screen over the lock screen (Android 14+)
  const [overlay, setOverlay] = useState(true); // battery: OnePlus/Oppo/Xiaomi/Vivo… only
  const [notices, setNotices] = useState(true);

  const check = useCallback(async () => {
    setAccount(await canRingFullScreen());
    setOverlay(await isBatteryDone());
    setNotices(await areNotificationsOn());
  }, []);
  // Check when the screen is shown (e.g. coming back from Settings).
  useFocusEffect(
    useCallback(() => {
      check();
    }, [check]),
  );

  if (account && overlay && notices) return null;
  const steps = [!account, !overlay, !notices];
  const num = (i: number) => steps.slice(0, i + 1).filter(Boolean).length;
  return (
    <View style={styles.setup}>
      <Text style={styles.setupTitle}>Set up calls (one time)</Text>
      <Text style={styles.sub}>So your phone rings and opens HomeBridge when your child calls.</Text>
      {!account ? (
        <SetupStep
          n={num(0)}
          text={'Let calls ring on the lock screen: switch on "Allow full screen notifications" for HomeBridge.'}
          button="Open setting"
          onPress={async () => {
            await openFullScreenSettings();
            check();
          }}
        />
      ) : null}
      {!overlay ? (
        <SetupStep
          n={num(1)}
          text={
            'So calls ring on time: open Battery and choose "Allow background activity" (or "No restrictions") for HomeBridge.'
          }
          button="Open app settings"
          onPress={async () => {
            await openBatterySettings();
            check();
          }}
        />
      ) : null}
      {!notices ? (
        <SetupStep
          n={num(2)}
          text="Allow notifications: so you see missed calls and low-balance alerts."
          button="Allow notifications"
          onPress={async () => {
            await openNotificationSettings();
            check();
          }}
        />
      ) : null}
    </View>
  );
}

function SetupStep({ n, text, button, onPress }: { n: number; text: string; button: string; onPress: () => void }) {
  return (
    <View style={styles.step}>
      <Text style={styles.stepText}>
        {n}. {text}
      </Text>
      <Pressable style={styles.stepButton} onPress={onPress}>
        <Text style={styles.stepButtonText}>{button}</Text>
      </Pressable>
    </View>
  );
}

type Ringing = { call_id: string; call_type: 'audio' | 'video'; student_name: string };

function IncomingCard({ call, onDone }: { call: Ringing; onDone: () => void }) {
  return (
    <View style={styles.incoming}>
      <MaterialIcons name={call.call_type === 'video' ? 'videocam' : 'call'} size={30} color="#fff" />
      <View style={{ flex: 1 }}>
        <Text style={styles.incomingTitle}>{call.student_name} is calling</Text>
        <Text style={styles.incomingSub}>{call.call_type === 'video' ? 'Video call' : 'Audio call'}</Text>
      </View>
      <Pressable
        style={[styles.incomingButton, { backgroundColor: colors.danger }]}
        onPress={async () => {
          onDone();
          await supabase.rpc('parent_decline_call', { p_call_id: call.call_id });
        }}>
        <MaterialIcons name="call-end" size={24} color="#fff" />
      </Pressable>
      <Pressable
        style={[styles.incomingButton, { backgroundColor: '#fff' }]}
        onPress={() => {
          onDone();
          router.push({ pathname: '/call', params: { id: call.call_id } });
        }}>
        <MaterialIcons name="call" size={24} color={colors.success} />
      </Pressable>
    </View>
  );
}

function StudentCard({ student }: { student: Student }) {
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function callMe() {
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc('parent_call_me', { p_student_id: student.student_id });
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    if (!data.ok) return setMsg({ text: data.error, ok: false });
    setMsg({ text: `Sent. ${student.name} will see it the next time they log in at a kiosk.`, ok: true });
  }

  return (
    <>
      <View style={styles.card}>
        <Text style={styles.studentName}>{student.name}</Text>
        <Text style={styles.sub}>
          ID {student.code} · you are "{student.my_name}" (contact {student.slot})
        </Text>
        {student.is_blocked ? <Text style={styles.lowText}>This ID is blocked by the college for now.</Text> : null}
      </View>

      {/* "Call me": a message shown on the kiosk */}
      <Pressable
        disabled={busy}
        onPress={callMe}
        style={({ pressed }) => [styles.callMe, (pressed || busy) && { opacity: 0.7 }]}>
        <MaterialIcons name="notifications-active" size={26} color="#fff" />
        <Text style={styles.callMeText}>Ask {student.name} to call me</Text>
      </Pressable>
      {msg ? <Message text={msg.text} kind={msg.ok ? 'success' : 'error'} /> : null}
    </>
  );
}

type RecentCall = {
  call_id: string;
  student_name: string;
  call_type: 'audio' | 'video';
  created_at: string;
  outcome: 'ringing' | 'joined' | 'missed' | 'declined';
  seconds: number;
};

// "3 min 05 sec" / "45 sec"
function duration(secs: number) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? `${m} min ${String(s).padStart(2, '0')} sec` : `${s} sec`;
}

// "Today, 4:05 pm" / "Yesterday, 9:30 am" / "Sat 14 Nov, 6:10 pm"
function when(iso: string) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  const day = (x: Date) => x.toDateString();
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (day(d) === day(today)) return `Today, ${time}`;
  if (day(d) === day(yesterday)) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

// The calls of the last 7 days: name, how long, date and time.
function RecentCalls({ calls }: { calls: RecentCall[] | null }) {
  if (!calls) return null;
  return (
    <View style={{ marginTop: 28 }}>
      <Text style={styles.section}>Recent calls (last 7 days)</Text>
      {calls.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.sub}>No calls in the last 7 days.</Text>
        </View>
      ) : (
        <View style={[styles.card, { paddingVertical: 4 }]}>
          {calls.map((c, i) => {
            const talked = c.outcome === 'joined' || c.seconds > 0;
            const missed = !talked && c.outcome !== 'ringing';
            return (
              <View key={c.call_id} style={[styles.callRow, i > 0 && styles.callRowLine]}>
                <MaterialIcons
                  name={missed ? 'phone-missed' : c.call_type === 'video' ? 'videocam' : 'call'}
                  size={24}
                  color={missed ? colors.danger : colors.primary}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.callName}>{c.student_name}</Text>
                  <Text style={styles.callWhen}>{when(c.created_at)}</Text>
                </View>
                <Text style={[styles.callTime, missed && { color: colors.danger }]}>
                  {talked ? duration(c.seconds) : c.outcome === 'declined' ? 'Declined' : c.outcome === 'ringing' ? 'Ringing' : 'Missed'}
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, width: '100%', maxWidth: 560, alignSelf: 'center' },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 18 },
  hello: { fontSize: 24, fontWeight: '800', color: colors.text },
  sub: { fontSize: 14, color: colors.muted, marginTop: 4 },
  bell: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.danger,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  tabs: { flexDirection: 'row', backgroundColor: '#e6eaf0', borderRadius: radius, padding: 4, marginBottom: 14 },
  tab: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center' },
  tabOn: { backgroundColor: colors.card },
  tabText: { fontSize: 15, fontWeight: '600', color: colors.muted },
  tabTextOn: { color: colors.primary, fontWeight: '800' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 20,
  },
  cardTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  studentName: { fontSize: 22, fontWeight: '800', color: colors.text },
  lowText: { fontSize: 15, color: colors.danger, fontWeight: '700', marginTop: 10 },
  callMe: {
    marginTop: 16,
    backgroundColor: colors.primary, // blue, like the kiosk's messages button
    borderRadius: radius,
    paddingVertical: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  callMeText: { color: '#fff', fontSize: 18, fontWeight: '800' },
  setup: {
    backgroundColor: '#fff8e6',
    borderColor: '#f3d48a',
    borderWidth: 1,
    borderRadius: radius,
    padding: 16,
    marginBottom: 16,
  },
  setupTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
  step: { marginTop: 12 },
  stepText: { fontSize: 15, color: colors.text },
  stepButton: {
    marginTop: 8,
    alignSelf: 'flex-start',
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  stepButtonText: { color: '#fff', fontWeight: '800' },
  incoming: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.success,
    borderRadius: radius,
    padding: 16,
    marginBottom: 16,
  },
  incomingTitle: { color: '#fff', fontSize: 18, fontWeight: '800' },
  incomingSub: { color: '#e6f6ec', fontSize: 14, marginTop: 2 },
  incomingButton: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  section: { fontSize: 18, fontWeight: '800', color: colors.text, marginBottom: 10 },
  callRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12 },
  callRowLine: { borderTopWidth: 1, borderTopColor: colors.border },
  callName: { fontSize: 16, fontWeight: '700', color: colors.text },
  callWhen: { fontSize: 13, color: colors.muted, marginTop: 2 },
  callTime: { fontSize: 14, fontWeight: '700', color: colors.text },
  logout: { marginTop: 32, alignSelf: 'center', padding: 10 },
  logoutText: { color: colors.danger, fontWeight: '700', fontSize: 15 },
});
