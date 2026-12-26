// Phones have no front panel: everything here does nothing. Same names as panel.ts.
export type PanelKey = 'up' | 'down' | 'ok' | 'back' | 'service';

export const isPanelConnected = (): boolean => false;
export const panelCard = (): string | null => null;

export function onPanelChange(_listener: () => void): () => void {
  return () => {};
}

export const panelRequired = false;
export function restartKiosk() {}
export function onServiceKey(_listener: () => void): () => void {
  return () => {};
}

export function onPanelKey(_listener: (key: PanelKey) => void, _onTop = false): () => void {
  return () => {};
}

export function usePanelConnected(): boolean {
  return false;
}
