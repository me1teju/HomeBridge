import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { subscribeToCards } from './cardReader';

/**
 * Run `onCard(uid)` for each card tapped while this screen is the one on screen.
 * When another screen opens on top, that screen gets the cards instead.
 */
export function useCardTap(onCard: (uid: string) => void) {
  const latest = useRef(onCard);
  useEffect(() => {
    latest.current = onCard;
  }, [onCard]);

  useFocusEffect(
    useCallback(() => subscribeToCards((uid) => latest.current(uid)), []),
  );
}
