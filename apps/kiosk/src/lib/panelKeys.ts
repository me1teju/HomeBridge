// Button-only use of a screen: UP / DOWN move a highlight, OK presses it, BACK leaves.
// Does nothing without a front panel (always the case on phones).
import { useFocusEffect } from 'expo-router';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { type View, type ViewStyle } from 'react-native';
import { onPanelKey, usePanelConnected, type PanelKey } from '@/lib/panel';
import { useSession } from '@/lib/session';

// Big and bright: it has to be seen from about 1 m behind glass.
export const highlight: ViewStyle = { outlineWidth: 6, outlineStyle: 'solid', outlineColor: '#ff8a00' };

/** Panel buttons, only while this screen is the one on show. */
export function usePanelKeys(handle: (key: PanelKey) => void) {
  const { touched } = useSession();
  const latest = useRef({ handle, touched });
  latest.current = { handle, touched };
  useFocusEffect(
    useCallback(
      () =>
        onPanelKey((key) => {
          latest.current.touched();
          latest.current.handle(key);
        }),
      [],
    ),
  );
}

/** Panel buttons for something drawn over the screens: it gets them instead of the screen. */
export function useOverlayKeys(handle: (key: PanelKey) => void) {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(() => onPanelKey((key) => latest.current(key), true), []);
}

type Item = { id: string; press: () => void };

function useMenu(items: Item[], onBack: (() => void) | undefined, useKeys: (handle: (key: PanelKey) => void) => void) {
  const connected = usePanelConnected();
  const [chosen, setChosen] = useState<string | null>(null);
  // By name, so the highlight stays put when the list changes (e.g. a button goes grey).
  const index = Math.max(0, items.findIndex((i) => i.id === chosen));
  const selected = connected ? (items[index]?.id ?? null) : null;

  useKeys((key) => {
    if (key === 'up' && items.length) setChosen(items[(index - 1 + items.length) % items.length].id);
    else if (key === 'down' && items.length) setChosen(items[(index + 1) % items.length].id);
    else if (key === 'ok') items[index]?.press();
    else if (key === 'back') onBack?.();
  });

  // Keep the highlighted item on screen (in a browser a View is a real page element).
  const node = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    (node.current as unknown as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  return (id: string) => ({
    ref: id === selected ? node : undefined,
    style: id === selected ? highlight : null,
  });
}

/** A highlighted list on a screen. `items` = what OK does for each, top to bottom. */
export function usePanelMenu(items: Item[], onBack?: () => void) {
  return useMenu(items, onBack, usePanelKeys);
}

/** The same, for something drawn over the screens. */
export function useOverlayMenu(items: Item[], onBack?: () => void) {
  return useMenu(items, onBack, useOverlayKeys);
}
