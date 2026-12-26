import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Message, pressedStyle } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth, type Student } from '@/lib/auth';
import { confirm } from '@/lib/confirm';
import { CALLS_SUPPORTED, answeredHere } from '@/lib/incoming';
import { useT } from '@/lib/language';
import type { StringKey } from '@/lib/strings';
import { callsMayNotRing } from '@/lib/setup';
import { colors, radius } from '@/lib/theme';
import { versionText } from '@/lib/version';

// Home: the linked student(s), "Call me", and the calls of the last 7 days.
export default function HomeScreen() {
  const { home, refresh, signOut } = useAuth();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const t = useT();

  // Recent calls (last 7 days), fetched by the server for this parent only.
  const [calls, setCalls] = useState<RecentCall[] | null>(null);
  const loadCalls = useCallback(async () => {
    const { data } = await api.parent.recentCalls<RecentCall[]>();
    if (data) setCalls(data);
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
  // Only while this screen is in front: the card is shown here alone, and during a
  // call the checks would compete with the video.
  const loaded = !!home;
  useFocusEffect(
    useCallback(() => {
      if (!loaded) return;
      const check = async () => {
        const { data } = await api.parent.ringing<Ringing[]>();
        // Leave out a call this phone is already in (it would look like it's ringing again).
        setRinging((data ?? []).filter((r) => !answeredHere(r.call_id)));
      };
      check();
      const t = setInterval(check, 4000);
      return () => clearInterval(t);
    }, [loaded]),
  );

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
            <Text style={styles.hello}>{t('home.hello', { name: home.parent.name })}</Text>
            <Text style={styles.sub}>{home.parent.phone.replace(/^\+91/, '+91 ')}</Text>
          </View>
          <Pressable
            onPress={() => router.push('/language')}
            style={({ pressed }) => [styles.bell, { marginRight: 10 }, pressed && pressedStyle]}
            accessibilityRole="button"
            accessibilityLabel={t('lang.button')}>
            <MaterialIcons name="translate" size={24} color={colors.primary} />
          </Pressable>
          <Pressable
            onPress={() => router.push('/notifications')}
            style={({ pressed }) => [styles.bell, pressed && pressedStyle]}
            accessibilityRole="button">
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
            <Text style={styles.cardTitle}>{t('home.noStudentTitle')}</Text>
            <Text style={styles.sub}>{t('home.noStudentText', { phone: home.parent.phone.replace(/^\+91/, '') })}</Text>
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
                    style={({ pressed }) => [styles.tab, selected.student_id === s.student_id && styles.tabOn, pressed && pressedStyle]}>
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
            if (await confirm(t('home.logoutQ'), t('home.logoutText'), t('home.logout'))) signOut();
          }}>
          <Text style={styles.logoutText}>{t('home.logout')}</Text>
        </Pressable>
        <Pressable style={styles.deleteAccount} onPress={() => router.push('/delete-account')}>
          <Text style={styles.deleteAccountText}>{t('home.delete')}</Text>
        </Pressable>
        <Text style={styles.version}>{versionText()}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

// Status row at the top of home (owner, 2026-12-07): green "Calls are ready" or
// red "Calls may not ring". Either way it opens Call settings (app/call-settings.tsx),
// which lists what is on/off, turns things on, and has the test call.
// Checked again whenever the home screen is shown (e.g. back from Settings).
function CallSetupCard() {
  const [needsFix, setNeedsFix] = useState(false);
  const t = useT();
  useFocusEffect(
    useCallback(() => {
      callsMayNotRing().then(setNeedsFix, () => {});
    }, []),
  );
  return (
    <Pressable
      onPress={() => router.push('/call-settings')}
      style={({ pressed }) => [styles.status, needsFix ? styles.statusBad : styles.statusOk, pressed && { opacity: 0.7 }]}
      accessibilityRole="button">
      <MaterialIcons
        name={needsFix ? 'warning' : 'check-circle'}
        size={26}
        color={needsFix ? colors.danger : colors.success}
      />
      <View style={{ flex: 1 }}>
        <Text style={styles.statusTitle}>{t(needsFix ? 'home.mayNotRing' : 'home.callsReady')}</Text>
        <Text style={styles.statusSub}>{t(needsFix ? 'home.tapToFix' : 'home.callSettingsSub')}</Text>
      </View>
      <MaterialIcons name="chevron-right" size={28} color={colors.muted} />
    </Pressable>
  );
}

type Ringing = { call_id: string; call_type: 'audio' | 'video'; student_name: string };

function IncomingCard({ call, onDone }: { call: Ringing; onDone: () => void }) {
  const t = useT();
  return (
    <View style={styles.incoming}>
      <MaterialIcons name={call.call_type === 'video' ? 'videocam' : 'call'} size={30} color="#fff" />
      <View style={{ flex: 1 }}>
        <Text style={styles.incomingTitle}>{t('home.calling', { name: call.student_name })}</Text>
        <Text style={styles.incomingSub}>{t(call.call_type === 'video' ? 'home.videoCall' : 'home.audioCall')}</Text>
      </View>
      <Pressable
        style={({ pressed }) => [styles.incomingButton, { backgroundColor: colors.danger }, pressed && pressedStyle]}
        onPress={async () => {
          onDone();
          await api.parent.decline(call.call_id);
        }}>
        <MaterialIcons name="call-end" size={24} color="#fff" />
      </Pressable>
      <Pressable
        style={({ pressed }) => [styles.incomingButton, { backgroundColor: '#fff' }, pressed && pressedStyle]}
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
  const t = useT();

  async function callMe() {
    setBusy(true);
    setMsg(null);
    const { data, error } = await api.parent.callMe<{ ok: boolean; error?: string }>(student.student_id);
    setBusy(false);
    if (error) return setMsg({ text: error.message, ok: false });
    if (!data.ok) return setMsg({ text: data.error ?? '', ok: false });
    setMsg({ text: t('home.sent', { name: student.name }), ok: true });
  }

  return (
    <>
      <View style={styles.card}>
        <Text style={styles.studentName}>{student.name}</Text>
        <Text style={styles.sub}>
          {t('home.contactLine', { myName: student.my_name, slot: student.slot })}
        </Text>
        {student.is_blocked ? <Text style={styles.lowText}>{t('home.blocked')}</Text> : null}
      </View>

      {/* "Call me": a message shown on the kiosk */}
      <Pressable
        disabled={busy}
        onPress={callMe}
        style={({ pressed }) => [styles.callMe, (pressed || busy) && pressedStyle]}>
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <MaterialIcons name="notifications-active" size={26} color="#fff" style={{ flexShrink: 0 }} />
        )}
        <Text style={styles.callMeText}>{t('home.askCall', { name: student.name })}</Text>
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

type T = (key: StringKey, vars?: Record<string, string | number>) => string;

// "3 min 05 sec" / "45 sec"
function duration(secs: number, t: T) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m > 0 ? t('home.minSec', { m, s: String(s).padStart(2, '0') }) : t('home.sec', { s });
}

// "Today, 4:05 pm" / "Yesterday, 9:30 am" / "Sat 14 Nov, 6:10 pm"
// (the date and time themselves stay in English digits for now)
function when(iso: string, t: T) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  const day = (x: Date) => x.toDateString();
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (day(d) === day(today)) return t('home.today', { time });
  if (day(d) === day(yesterday)) return t('home.yesterday', { time });
  return `${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`;
}

// The calls of the last 7 days: name, how long, date and time.
function RecentCalls({ calls }: { calls: RecentCall[] | null }) {
  const t = useT();
  if (!calls) return <ActivityIndicator style={{ marginTop: 28 }} color={colors.primary} />;
  return (
    <View style={{ marginTop: 28 }}>
      <Text style={styles.section}>{t('home.recent')}</Text>
      {calls.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.sub}>{t('home.noCalls')}</Text>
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
                  <Text style={styles.callWhen}>{when(c.created_at, t)}</Text>
                </View>
                <Text style={[styles.callTime, missed && { color: colors.danger }]}>
                  {talked
                    ? duration(c.seconds, t)
                    : t(c.outcome === 'declined' ? 'home.declined' : c.outcome === 'ringing' ? 'home.ringing' : 'home.missed')}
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
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  // Long sentences (some languages, long names) wrap onto two lines instead of pushing the icon out.
  callMeText: { color: '#fff', fontSize: 18, fontWeight: '800', flexShrink: 1, textAlign: 'center' },
  status: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: radius,
    borderWidth: 1,
    padding: 14,
    marginBottom: 16,
  },
  statusOk: { backgroundColor: '#e6f6ed', borderColor: '#b7e4c7' },
  statusBad: { backgroundColor: '#fff8e6', borderColor: '#f3d48a' },
  statusTitle: { fontSize: 17, fontWeight: '800', color: colors.text },
  statusSub: { fontSize: 14, color: colors.muted, marginTop: 2 },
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
  logout: { marginTop: 28, alignSelf: 'center', padding: 10 },
  logoutText: { color: colors.danger, fontWeight: '700', fontSize: 15 },
  deleteAccount: { alignSelf: 'center', padding: 8 },
  deleteAccountText: { color: colors.muted, fontSize: 13, textDecorationLine: 'underline' },
  version: { color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 12 },
});
