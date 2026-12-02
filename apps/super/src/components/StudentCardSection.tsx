import { MaterialIcons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, Card, Message } from '@/components/ui';
import { isOffline } from '@/lib/cards';
import { supabase } from '@/lib/supabase';
import { colors } from '@/lib/theme';
import { showCardToast } from '@/services/cardReader';
import { useCardTap } from '@/services/useCardTap';

// The "Card" section on a student's page (cards, 2026-12-02).
//  * no card: "Give card" → Give card screen
//  * card: its number and the date it was linked, and "Replace card (lost or damaged)"
//  * there is no "Remove card" (a card is freed only when its student is deleted)
// A card tapped on this page does nothing: Give card / Replace card must be pressed first.
type ActiveCard = { card_uid: string; assigned_at: string | null };

export function StudentCardSection({ studentId }: { studentId: string }) {
  const [card, setCard] = useState<ActiveCard | null | undefined>(undefined); // undefined = loading
  const [error, setError] = useState<string | null>(null);

  // Reload whenever the page is shown again (e.g. back from Give / Replace card).
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      supabase
        .from('student_cards')
        .select('card_uid, assigned_at')
        .eq('student_id', studentId)
        .eq('status', 'active')
        .maybeSingle()
        .then(({ data, error }) => {
          if (cancelled) return;
          if (error) return setError(isOffline(error) ? 'No internet: can’t show the card now.' : error.message);
          setError(null);
          setCard((data as ActiveCard | null) ?? null);
        });
      return () => {
        cancelled = true;
      };
    }, [studentId]),
  );

  useCardTap(() => showCardToast('Press Give card or Replace card first'));

  return (
    <Card title="Card">
      {error ? <Message text={error} /> : null}
      {card === undefined ? (
        <Text style={styles.muted}>…</Text>
      ) : card ? (
        <>
          <View style={styles.row}>
            <MaterialIcons name="contactless" size={26} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.uid}>{card.card_uid}</Text>
              {card.assigned_at ? (
                <Text style={styles.muted}>
                  Linked on{' '}
                  {new Date(card.assigned_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                </Text>
              ) : null}
            </View>
          </View>
          <Button
            title="Replace card (lost or damaged)"
            variant="secondary"
            onPress={() => router.push({ pathname: '/students/replace-card', params: { studentId } })}
          />
        </>
      ) : (
        <>
          <Text style={styles.muted}>No card yet.</Text>
          <Button title="Give card" onPress={() => router.push({ pathname: '/students/give-card', params: { studentId } })} />
        </>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  uid: { fontSize: 18, fontWeight: '700', color: colors.text, letterSpacing: 1 },
  muted: { fontSize: 14, color: colors.muted },
});
