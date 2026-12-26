// Card login (owner, 2026-12-12). A super user chooses per kiosk how students log in
// (kiosks.login_mode, Super app → kiosk page):
//   'id'          typed student ID only: the old way. The NFC reader is never started.
//   'card'        the student puts their card (the recharge card) in the slot behind the phone
//   'id_or_card'  both
//
// While card login is on:
//   * a card put in the slot logs that student in (the server finds the student from the card)
//   * while someone is logged in, other cards are ignored (so a second card can never start a
//     new login while the first student's call is still running); the student logs out first
//   * taking the logged-in card out logs the student out AND ends a running call at once
//     (owner's choice); the server ends the call (kiosk_student_logout 'card_removed')
//   * after an app restart, a login opened by card is kept only if that card is found in the
//     slot within RESTORE_WAIT_MS
// Phones that can't report a card leaving (watching = false) fall back to the 2-minute idle logout.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, ToastAndroid } from 'react-native';
import { isEnabled, isSupported, openNfcSettings, startCardReader } from '@/lib/cardReader';
import { useKiosk, type LoginMode } from '@/lib/kiosk';
import { useSession } from '@/lib/session';

const RESTORE_WAIT_MS = 5000;
// The Pi's front panel connects just after the page opens, so the browser checks more often.
const NFC_CHECK_MS = Platform.OS === 'web' ? 500 : 5000;

type Nfc = 'ready' | 'off' | 'missing'; // missing = no NFC on this phone, or not in this app build

type CardLoginState = {
  mode: LoginMode;
  nfc: Nfc;
  busy: boolean; // a card was just read, logging in…
  error: string | null; // why the last card was refused
  openNfcSettings: () => void;
};

const CardLoginContext = createContext<CardLoginState>({
  mode: 'id',
  nfc: 'missing',
  busy: false,
  error: null,
  openNfcSettings: () => {},
});

function toast(message: string) {
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.LONG);
}

export function CardLoginProvider({ children }: { children: ReactNode }) {
  const { status } = useKiosk();
  const { session, restoring, loginWithCard, logout } = useSession();
  const mode: LoginMode = status.state === 'ready' ? status.loginMode : 'id';
  const active = mode !== 'id';

  const [nfc, setNfc] = useState<Nfc>('missing');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The reader's callbacks always see the latest values through these.
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const restoringRef = useRef(restoring);
  restoringRef.current = restoring;
  const busyRef = useRef(false);
  const cardInSlot = useRef<string | null>(null);
  const lastTried = useRef<string | null>(null); // Pi: don't retry the same card by itself
  const madeNow = useRef<string | null>(null); // Pi: the card used for a login since the app started

  const onCard = useCallback(
    async (uid: string) => {
      cardInSlot.current = uid;
      if (restoringRef.current) return; // the restore check below decides
      const s = sessionRef.current;
      if (s && s.cardUid === uid) return; // the logged-in card, still there
      if (s) {
        toast('Someone is logged in. Please log out first.');
        return;
      }
      if (busyRef.current) return;
      busyRef.current = true;
      lastTried.current = uid;
      madeNow.current = uid;
      setBusy(true);
      setError(null);
      const err = await loginWithCard(uid);
      busyRef.current = false;
      setBusy(false);
      if (err) setError(err);
    },
    [loginWithCard],
  );

  const onRemoved = useCallback(
    (uid: string) => {
      if (cardInSlot.current === uid) cardInSlot.current = null;
      if (lastTried.current === uid) lastTried.current = null;
      setError(null);
      const s = sessionRef.current;
      if (s && s.cardUid === uid) logout('card_removed');
    },
    [logout],
  );

  // Start the reader only while card login is on.
  const onCardRef = useRef(onCard);
  onCardRef.current = onCard;
  const onRemovedRef = useRef(onRemoved);
  onRemovedRef.current = onRemoved;
  useEffect(() => {
    if (!active) {
      setError(null);
      return;
    }
    cardInSlot.current = null;
    const stop = startCardReader({
      onCard: (uid) => onCardRef.current(uid),
      onRemoved: (uid) => onRemovedRef.current(uid),
    });
    return () => {
      stop();
      cardInSlot.current = null;
    };
  }, [active]);

  // Is NFC there and switched on? Checked now and then, so "Switch on NFC" goes away by itself.
  useEffect(() => {
    if (!active) return;
    const check = () => setNfc(!isSupported() ? 'missing' : isEnabled() ? 'ready' : 'off');
    check();
    const t = setInterval(check, NFC_CHECK_MS);
    return () => clearInterval(t);
  }, [active]);

  // After an app restart: a login opened by card stays only if that card is in the slot.
  const logoutRef = useRef(logout);
  logoutRef.current = logout;
  const restoredId = useRef<string | null>(null);
  useEffect(() => {
    if (restoring || !active || !session?.cardUid) return;
    // Pi: a login made just now by a card is not a restored one.
    if (Platform.OS === 'web' && madeNow.current !== null) return;
    if (restoredId.current === session.id) return;
    restoredId.current = session.id;
    if (cardInSlot.current === session.cardUid) return;
    const id = session.id;
    const card = session.cardUid;
    const t = setTimeout(() => {
      const s = sessionRef.current;
      if (s && s.id === id && cardInSlot.current !== card) logoutRef.current('card_removed');
    }, RESTORE_WAIT_MS);
    return () => clearTimeout(t);
  }, [restoring, active, session?.id, session?.cardUid]);

  // Pi: the card was taken out (or swapped) while its login was still on the way: log that
  // login out at once.
  useEffect(() => {
    if (Platform.OS !== 'web' || busy || restoring || !session?.cardUid) return;
    // (A login brought back after a restart isn't "made now": it gets its own 5 seconds, above.)
    if (madeNow.current === session.cardUid && cardInSlot.current !== session.cardUid) {
      logoutRef.current('card_removed');
    }
  }, [busy, restoring, session?.id, session?.cardUid]);

  // Pi: whenever nobody is logged in, a card that is in the slot and hasn't been tried yet is
  // logged in. (It was put in during start-up, or during another card's login or logout.)
  useEffect(() => {
    if (Platform.OS !== 'web' || restoring || busy) return;
    if (session) {
      if (session.cardUid) lastTried.current = session.cardUid;
      return;
    }
    const uid = cardInSlot.current;
    if (uid && uid !== lastTried.current) onCardRef.current(uid);
  }, [restoring, busy, session?.id]);

  // A new login (by card or ID) clears the last refusal.
  useEffect(() => {
    if (session) setError(null);
  }, [session]);

  return (
    <CardLoginContext.Provider value={{ mode, nfc, busy, error, openNfcSettings }}>
      {children}
    </CardLoginContext.Provider>
  );
}

export function useCardLogin() {
  return useContext(CardLoginContext);
}
