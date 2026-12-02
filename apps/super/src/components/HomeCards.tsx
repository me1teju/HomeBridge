import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui';
import { countNoCardStudents, isOffline, useNfcState, type CardResult } from '@/lib/cards';
import { openNfcSettings } from '@/services/cardReader';
import { supabase } from '@/lib/supabase';
import { colors, radius } from '@/lib/theme';
import { useCardTap } from '@/services/useCardTap';

// Home's card pieces (cards, 2026-12-02).
// <HomeCardTaps />: Home is THE screen for card taps. A tap is looked up (lookup_card) and:
//   new card      → banner with "Add new student" / "Give to a student on the list"
//   student's card→ banner, then straight to Recharge for that student
//   blocked       → banner, stay on Home
//   other campus  → banner, stay on Home
//   no internet   → banner
// A card never recharges anything by itself: the Recharge screen still asks for the amount.
// <NoCardButton />: "No card yet" with how many students of this campus have no card.

type Banner =
  | { kind: 'new'; uid: string }
  | { kind: 'student'; text: string }
  | { kind: 'problem'; text: string };

export function HomeCardTaps() {
  const [reading, setReading] = useState(false);
  const busy = useRef(false); // ignore taps until the current one is done
  const [banner, setBanner] = useState<Banner | null>(null);

  useCardTap(async (uid) => {
    if (busy.current) return;
    busy.current = true;
    setReading(true);
    setBanner(null);
    try {
      const { data, error } = await supabase.rpc('lookup_card', { p_uid: uid });
      if (error) {
        return setBanner({
          kind: 'problem',
          text: isOffline(error) ? 'No internet – can’t read this card now' : error.message,
        });
      }
      const r = data as CardResult;
      if (!r.ok) return setBanner({ kind: 'problem', text: r.message ?? 'This card can’t be read.' });
      const cardUid = r.card_uid ?? uid;
      switch (r.status) {
        case 'unassigned':
          return setBanner({ kind: 'new', uid: cardUid });
        case 'assigned':
          setBanner({ kind: 'student', text: `${r.name} · ${r.student_code}` });
          return router.push({ pathname: '/recharge/[id]', params: { id: r.student_id!, card: cardUid } });
        case 'blocked':
          return setBanner({
            kind: 'problem',
            text: `Blocked card – reported lost or damaged${r.name ? ` (was ${r.name})` : ''}`,
          });
        default:
          return setBanner({ kind: 'problem', text: 'This card belongs to another campus' });
      }
    } finally {
      busy.current = false;
      setReading(false);
    }
  });

  if (reading) {
    return (
      <View style={[styles.banner, styles.bannerInfo]}>
        <ActivityIndicator color={colors.primary} />
        <Text style={styles.bannerText}>Reading card…</Text>
      </View>
    );
  }
  if (!banner) return null;

  const close = (
    <Pressable onPress={() => setBanner(null)} hitSlop={8} accessibilityLabel="Close">
      <MaterialIcons name="close" size={20} color={colors.muted} />
    </Pressable>
  );

  if (banner.kind === 'new') {
    return (
      <View style={[styles.banner, styles.bannerInfo, styles.column]}>
        <View style={styles.row}>
          <MaterialIcons name="contactless" size={22} color={colors.primary} />
          <Text style={[styles.bannerText, { flex: 1 }]}>New card – not linked to any student</Text>
          {close}
        </View>
        <Text style={styles.uid}>Card {banner.uid}</Text>
        <Button
          title="Add new student"
          onPress={() => router.push({ pathname: '/students/new', params: { card: banner.uid } })}
        />
        <Button
          title="Give to a student on the list"
          variant="secondary"
          onPress={() => router.push({ pathname: '/students/no-card', params: { card: banner.uid } })}
        />
      </View>
    );
  }

  return (
    <View style={[styles.banner, banner.kind === 'problem' ? styles.bannerProblem : styles.bannerInfo]}>
      <MaterialIcons
        name={banner.kind === 'problem' ? 'error-outline' : 'contactless'}
        size={22}
        color={banner.kind === 'problem' ? colors.danger : colors.primary}
      />
      <Text style={[styles.bannerText, { flex: 1 }, banner.kind === 'problem' && { color: colors.danger }]}>
        {banner.text}
      </Text>
      {close}
    </View>
  );
}

// A slim strip when the phone has NFC but it's switched off. useNfcState checks again
// whenever Home is shown and when the app comes back (e.g. from the NFC settings).
export function NfcOffStrip() {
  const nfc = useNfcState();
  if (nfc !== 'off') return null;
  return (
    <View style={styles.strip}>
      <MaterialIcons name="contactless" size={20} color={colors.danger} />
      <Text style={styles.stripText}>Turn on NFC to use cards</Text>
      <Pressable onPress={openNfcSettings} style={styles.stripButton} hitSlop={6}>
        <Text style={styles.stripButtonText}>Turn on</Text>
      </Pressable>
    </View>
  );
}

export function NoCardButton() {
  const [count, setCount] = useState<number | null>(null);

  // Recount whenever Home is shown again (a student may just have got a card).
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      countNoCardStudents().then(({ count, error }) => {
        if (!cancelled && !error) setCount(count);
      });
      return () => {
        cancelled = true;
      };
    }, []),
  );

  return (
    <Pressable
      onPress={() => router.push('/students/no-card')}
      style={({ pressed }) => [styles.noCard, pressed && { opacity: 0.6 }]}>
      <Text style={styles.noCardText}>No card yet</Text>
      <View style={styles.count}>
        <Text style={styles.countText}>{count === null ? '…' : count}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: radius,
    borderWidth: 1,
    padding: 14,
    marginBottom: 16,
  },
  column: { flexDirection: 'column', alignItems: 'stretch', gap: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bannerInfo: { backgroundColor: '#eef3ff', borderColor: '#c9d7fb' },
  bannerProblem: { backgroundColor: colors.dangerBg, borderColor: '#f3c4c4' },
  bannerText: { fontSize: 16, fontWeight: '700', color: colors.text },
  uid: { fontSize: 14, color: colors.muted, marginTop: 4, letterSpacing: 1 },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderColor: '#f3c4c4',
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 12,
  },
  stripText: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.danger },
  stripButton: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8, backgroundColor: colors.card, borderWidth: 1, borderColor: '#f3c4c4' },
  stripButtonText: { fontSize: 13, fontWeight: '700', color: colors.danger },
  noCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderRadius: radius,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
    marginBottom: 12,
  },
  noCardText: { fontSize: 17, fontWeight: '700', color: colors.text },
  count: { minWidth: 32, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: '#eef3ff', alignItems: 'center' },
  countText: { fontSize: 15, fontWeight: '700', color: colors.primary },
});
