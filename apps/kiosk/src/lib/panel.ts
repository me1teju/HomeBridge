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
type KeyListener = (key: PanelKey) => void;
const keyListeners = new Set<KeyListener>(); // screens
const topListeners = new Set<KeyListener>(); // things drawn over the screens: they get the keys first
const serviceListeners = new Set<() => void>();
let link: WebSocket | null = null;

/** True in the Pi build (scripts/pi/build-web.sh): no panel then means "Out of order". */
export const panelRequired = process.env.EXPO_PUBLIC_PI_KIOSK === '1';

// The Pi kiosk has no mouse user: never show the pointer.
if (panelRequired && typeof document !== 'undefined') {
  const style = document.createElement('style');
  style.textContent = '* { cursor: none !important; }';
  document.head.appendChild(style);
}

function update(nextConnected: boolean, nextCard: string | null) {
  if (nextConnected === connected && nextCard === card) return;
  connected = nextConnected;
  card = nextCard;
  listeners.forEach((l) => l());
}

function open() {
  const socket = new WebSocket(URL);
  link = socket;
  socket.onmessage = (e) => {
    let msg: { ev?: string; connected?: boolean; card?: string | null; uid?: string; k?: PanelKey };
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    // "connected: true" is ignored: it says nothing about the card, and the state line follows it.
    if (msg.ev === 'panel') {
      if (!msg.connected) update(false, null);
    }
    else if (msg.ev === 'state') update(true, msg.card ?? null);
    else if (msg.ev === 'card_in') update(true, msg.uid ?? null);
    else if (msg.ev === 'card_out') update(true, null);
    else if (msg.ev === 'key' && msg.k === 'service') serviceListeners.forEach((l) => l());
    else if (msg.ev === 'key' && msg.k) {
      const key = msg.k;
      [...(topListeners.size ? topListeners : keyListeners)].forEach((l) => l(key));
    }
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

export function onPanelKey(listener: KeyListener, onTop = false): () => void {
  const set = onTop ? topListeners : keyListeners;
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function onServiceKey(listener: () => void): () => void {
  serviceListeners.add(listener);
  return () => {
    serviceListeners.delete(listener);
  };
}

/** Ask the Pi (through the bridge) to restart. */
export function restartKiosk() {
  if (link?.readyState === WebSocket.OPEN) link.send(JSON.stringify({ cmd: 'restart' }));
}

export function usePanelConnected(): boolean {
  return useSyncExternalStore(onPanelChange, isPanelConnected, () => false);
}
