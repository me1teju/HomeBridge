// Raspberry Pi front panel (card slot and buttons), through the panel bridge on the same
// computer (scripts/pi/panel_bridge.py, docs/pi-panel-protocol.md).
// Phone version: panel.native.ts (does nothing). Must export the same names.
import { useSyncExternalStore } from 'react';

export type PanelKey = 'up' | 'down' | 'ok' | 'back' | 'service';

const URL = 'ws://127.0.0.1:8765';
const RETRY_MS = 2000;

let connected = false;
let card: string | null = null;
const listeners = new Set<() => void>();
const keyListeners = new Set<(key: PanelKey) => void>();

function update(nextConnected: boolean, nextCard: string | null) {
  if (nextConnected === connected && nextCard === card) return;
  connected = nextConnected;
  card = nextCard;
  listeners.forEach((l) => l());
}

function open() {
  const socket = new WebSocket(URL);
  socket.onmessage = (e) => {
    let msg: { ev?: string; connected?: boolean; card?: string | null; uid?: string; k?: PanelKey };
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (msg.ev === 'panel') update(!!msg.connected, msg.connected ? card : null);
    else if (msg.ev === 'state') update(true, msg.card ?? null);
    else if (msg.ev === 'card_in') update(true, msg.uid ?? null);
    else if (msg.ev === 'card_out') update(true, null);
    else if (msg.ev === 'key' && msg.k) keyListeners.forEach((l) => l(msg.k as PanelKey));
  };
  socket.onclose = () => {
    update(false, null);
    setTimeout(open, RETRY_MS);
  };
}

// Only a page served by this computer (the Pi, or a laptop while testing) looks for a bridge.
if (typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location?.hostname)) {
  open();
}

export const isPanelConnected = () => connected;
export const panelCard = () => card;

/** Called whenever "connected" or the card in the slot changes. */
export function onPanelChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function onPanelKey(listener: (key: PanelKey) => void): () => void {
  keyListeners.add(listener);
  return () => {
    keyListeners.delete(listener);
  };
}

export function usePanelConnected(): boolean {
  return useSyncExternalStore(onPanelChange, isPanelConnected, () => false);
}
