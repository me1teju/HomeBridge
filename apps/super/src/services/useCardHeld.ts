import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { isCardOnPhone, showCardToast, subscribeToCardRemoval } from './cardReader';

// Correction list item 4 (owner, 2026-12-02): during any card action (recharge, add student,
// give card, replace card) the card must stay on the phone. If it is taken away, the action
// stops and the app goes back to Home.
//
// useCardHeld(uid): while this screen is on screen and `uid` is set, watch that card. If it is
// already gone when the screen opens, or leaves later, show "Card removed…" and go to Home.
// Pass null (or active=false) when no card is involved yet, or after the action is saved.
export function goHomeCardRemoved() {
  showCardToast('Card removed. The action was stopped.');
  if (router.canDismiss()) router.dismissAll();
}

export function useCardHeld(uid: string | null | undefined, active = true) {
  useFocusEffect(
    useCallback(() => {
      if (!uid || !active) return;
      if (!isCardOnPhone(uid)) {
        goHomeCardRemoved();
        return;
      }
      return subscribeToCardRemoval((removed) => {
        if (removed === uid) goHomeCardRemoved();
      });
    }, [uid, active]),
  );
}
