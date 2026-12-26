// A short, skippable tour of the home screen for parents who are new to
// smartphones. Each step darkens the screen except the one thing it explains,
// draws a bright outline round it and points at it with a speech bubble.
// It shows once (remembered on this phone) and can be opened again with
// "Show the tour again" at the bottom of the home screen.
// It is drawn inside the home screen (not a pop-up window), so the
// "Get ready for calls" setup covers it and the tour waits until the parent
// comes back to home.
import AsyncStorage from '@react-native-async-storage/async-storage';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useEffect, useRef, useState, type ComponentProps, type ComponentRef, type RefObject } from 'react';
import { Pressable, StyleSheet, Text, View, type ScrollView } from 'react-native';
import { useT } from '@/lib/language';
import type { StringKey } from '@/lib/strings';
import { colors, radius } from '@/lib/theme';

const SEEN_KEY = 'hb.tourSeen';
const DIM = 'rgba(15, 25, 45, 0.72)';
const GAP = 6; // space between the outline and the thing it surrounds
const ARROW = 16;
const FRAME = 3000; // thicker than any phone screen, so the frame covers it all

export type ViewRef = ComponentRef<typeof View>;
type ScrollRef = ComponentRef<typeof ScrollView>;
type Target = RefObject<ViewRef | null>;
export type TourTargets = {
  child?: Target; // the child's name card (only when a child is linked)
  callMe?: Target; // "Ask … to call me" (only when a child is linked)
  bell: Target;
  recent?: Target; // recent calls (only when a child is linked)
  test?: Target; // "Make a test call" (only where calls can ring)
  lang: Target;
  again: Target; // "Show the tour again"
};

type Card = {
  icon?: ComponentProps<typeof MaterialIcons>['name'];
  title: StringKey;
  text: StringKey;
  target?: Target;
};

function cards(t: TourTargets): Card[] {
  const list: (Card | false | undefined)[] = [
    { icon: 'waving-hand', title: 'tour.welcomeTitle', text: 'tour.welcomeText' },
    t.child && { title: 'tour.childTitle', text: 'tour.childText', target: t.child },
    t.callMe && { title: 'tour.callMeTitle', text: 'tour.callMeText', target: t.callMe },
    { title: 'tour.bellTitle', text: 'tour.bellText', target: t.bell },
    t.recent && { title: 'tour.recentTitle', text: 'tour.recentText', target: t.recent },
    t.test && { title: 'tour.testTitle', text: 'tour.testText', target: t.test },
    { title: 'tour.langTitle', text: 'tour.langText', target: t.lang },
    { title: 'tour.doneTitle', text: 'tour.doneText', target: t.again },
  ];
  return list.filter((c): c is Card => !!c);
}

// true = show the tour now. Starts hidden until the phone's note is read.
export function useTour() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(SEEN_KEY)
      .then((seen) => setOpen(!seen))
      .catch(() => {}); // can't read it: don't show the tour
  }, []);
  const close = () => {
    setOpen(false);
    AsyncStorage.setItem(SEEN_KEY, '1').catch(() => {});
  };
  return { open, show: () => setOpen(true), close };
}

type Box = { x: number; y: number; w: number; h: number };

function measure(ref: RefObject<ViewRef | null>): Promise<Box | null> {
  return new Promise((resolve) => {
    if (!ref.current) return resolve(null);
    ref.current.measureInWindow((x, y, w, h) => resolve(w || h ? { x, y, w, h } : null));
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function Tour({
  targets,
  scrollRef,
  scrollY,
  onClose,
}: {
  targets: TourTargets;
  scrollRef: RefObject<ScrollRef | null>;
  scrollY: RefObject<number>; // how far the home screen is scrolled now
  onClose: () => void;
}) {
  const t = useT();
  const list = cards(targets);
  const [step, setStep] = useState(0);
  const card = list[Math.min(step, list.length - 1)];
  const last = step >= list.length - 1;

  const rootRef = useRef<ViewRef>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  // undefined = still finding it (screen just dark), null = no target (centred card)
  const [hole, setHole] = useState<Box | null | undefined>(undefined);

  // For each step: scroll the thing into view, then find where it is on screen.
  useEffect(() => {
    let cancelled = false;
    setHole(undefined);
    (async () => {
      if (!card.target || !size) return setHole(null);
      await wait(50);
      let root = await measure(rootRef);
      let box = await measure(card.target);
      if (!root || !box) return !cancelled && setHole(null);
      const top = box.y - root.y;
      const shown = Math.min(box.h, size.h * 0.4);
      // Not comfortably on screen (room for the bubble too): scroll to it.
      if (top < 90 || top + shown > size.h - 260) {
        scrollRef.current?.scrollTo({ y: Math.max(0, scrollY.current + top - size.h * 0.3), animated: false });
        await wait(200);
        root = await measure(rootRef);
        box = await measure(card.target);
        if (!root || !box) return !cancelled && setHole(null);
      }
      if (cancelled) return;
      // Very tall things (the call list) are outlined only partly.
      setHole({ x: box.x - root.x, y: box.y - root.y, w: box.w, h: Math.min(box.h, size.h * 0.4) });
    })();
    return () => {
      cancelled = true;
    };
  }, [step, size]); // eslint-disable-line react-hooks/exhaustive-deps

  const buttons = (
    <>
      <Pressable
        style={({ pressed }) => [styles.next, pressed && { opacity: 0.8 }]}
        onPress={() => (last ? onClose() : setStep(step + 1))}>
        <Text style={styles.nextText}>{t(last ? 'tour.done' : 'tour.next')}</Text>
      </Pressable>
      <View style={styles.row}>
        {step > 0 ? (
          <Pressable style={styles.small} onPress={() => setStep(step - 1)}>
            <Text style={styles.smallText}>{t('tour.back')}</Text>
          </Pressable>
        ) : (
          <View />
        )}
        {!last ? (
          <Pressable style={styles.small} onPress={onClose}>
            <Text style={styles.smallText}>{t('tour.skip')}</Text>
          </Pressable>
        ) : null}
      </View>
    </>
  );

  const counter = <Text style={styles.counter}>{t('tour.counter', { n: step + 1, total: list.length })}</Text>;

  let content = null;
  if (hole === null && size) {
    // No target: a card in the middle of a dark screen.
    content = (
      <View style={[StyleSheet.absoluteFill, styles.dim, styles.center]}>
        <View style={[styles.bubble, styles.centerCard]}>
          {counter}
          {card.icon ? (
            <View style={styles.iconCircle}>
              <MaterialIcons name={card.icon} size={44} color={colors.primary} />
            </View>
          ) : null}
          <Text style={[styles.title, { textAlign: 'center' }]}>{t(card.title)}</Text>
          <Text style={[styles.text, { textAlign: 'center' }]}>{t(card.text)}</Text>
          {buttons}
        </View>
      </View>
    );
  } else if (hole && size) {
    // Dark everywhere except a window round the target.
    const hx = Math.max(0, hole.x - GAP);
    const hy = Math.max(0, hole.y - GAP);
    const hw = Math.min(size.w - hx, hole.w + GAP * 2);
    const hh = hole.h + GAP * 2;
    const below = hy + hh / 2 < size.h / 2; // target in the top half: bubble goes below it
    const side = 16;
    const bubbleW = size.w - side * 2;
    const arrowLeft = Math.min(Math.max(hx + hw / 2 - side - ARROW / 2, 18), bubbleW - 18 - ARROW);
    content = (
      <>
        {/* One huge dark frame with a rounded hole in the middle: its thick
            border covers the whole screen except the window round the target. */}
        <View
          style={{
            position: 'absolute',
            left: hx - FRAME,
            top: hy - FRAME,
            width: hw + FRAME * 2,
            height: hh + FRAME * 2,
            borderWidth: FRAME,
            borderColor: DIM,
            borderRadius: radius + FRAME,
          }}
        />
        <View style={[styles.outline, { left: hx, top: hy, width: hw, height: hh }]} />

        <View
          style={[
            styles.bubble,
            { position: 'absolute', left: side, width: bubbleW },
            below ? { top: hy + hh + ARROW } : { bottom: size.h - hy + ARROW },
          ]}>
          <View
            style={[
              styles.arrow,
              { left: arrowLeft },
              below ? { top: -ARROW / 2 } : { bottom: -ARROW / 2 },
            ]}
          />
          {counter}
          <Text style={styles.title}>{t(card.title)}</Text>
          <Text style={styles.text}>{t(card.text)}</Text>
          {buttons}
        </View>
      </>
    );
  } else {
    content = <View style={[StyleSheet.absoluteFill, styles.dim]} />;
  }

  return (
    <View
      ref={rootRef}
      style={StyleSheet.absoluteFill}
      onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  dim: { backgroundColor: DIM },
  center: { alignItems: 'center', justifyContent: 'center', padding: 16 },
  outline: {
    position: 'absolute',
    borderWidth: 4,
    borderColor: '#ffc83d',
    borderRadius: radius,
  },
  bubble: {
    backgroundColor: colors.card,
    borderRadius: radius,
    padding: 20,
  },
  centerCard: { width: '100%', maxWidth: 420, alignItems: 'center' },
  arrow: {
    position: 'absolute',
    width: ARROW,
    height: ARROW,
    backgroundColor: colors.card,
    transform: [{ rotate: '45deg' }],
  },
  counter: { alignSelf: 'flex-end', color: colors.muted, fontSize: 14, fontWeight: '600' },
  iconCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: '#e8eefc',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    marginBottom: 16,
  },
  title: { fontSize: 21, fontWeight: '800', color: colors.text },
  text: { fontSize: 17, lineHeight: 25, color: colors.text, marginTop: 8 },
  next: {
    marginTop: 18,
    alignSelf: 'stretch',
    backgroundColor: colors.primary,
    borderRadius: radius,
    paddingVertical: 14,
    alignItems: 'center',
  },
  nextText: { color: colors.primaryText, fontSize: 18, fontWeight: '800' },
  row: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  small: { paddingVertical: 10, paddingHorizontal: 6 },
  smallText: { color: colors.muted, fontSize: 16, fontWeight: '700' },
});
