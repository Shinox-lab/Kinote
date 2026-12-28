import { useSyncExternalStore } from 'react';

// The one panel on the right: for which page or file it is open, and on what. A screen draws it for what it shows;
// opening it for something else replaces it.

export type PanelTab = 'details' | 'comments' | 'history';
export interface OpenPanel {
  id: string;
  tab: PanelTab;
  /** In a page's history: what changed, instead of the versions. */
  changes: boolean;
}

let open: OpenPanel | null = null;
const listeners = new Set<() => void>();

function set(next: OpenPanel | null): void {
  if (open?.id === next?.id && open?.tab === next?.tab && open?.changes === next?.changes) return;
  open = next;
  for (const l of [...listeners]) l();
}

export const getPanel = (): OpenPanel | null => open;
export const openPanel = (id: string, tab: PanelTab, { changes = false } = {}): void => set({ id, tab, changes });
export const closePanel = (): void => set(null);

export function subscribePanel(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The open panel, whatever it is open for. */
export function useAnyPanel(): OpenPanel | null {
  return useSyncExternalStore(subscribePanel, getPanel, () => null);
}

/** The panel when it is open for this page or file; else null. */
export function usePanel(id: string): OpenPanel | null {
  const any = useAnyPanel();
  return any?.id === id ? any : null;
}

/** Opens it, or closes it when it already shows that. */
export function togglePanel(id: string, tab: PanelTab): void {
  if (open?.id === id && open.tab === tab) closePanel();
  else openPanel(id, tab);
}

export const PANEL_TAB_LABEL: Record<PanelTab, string> = { details: 'Details', comments: 'Comments', history: 'History' };

export function panelTabs(comments: boolean): PanelTab[] {
  return comments ? ['details', 'comments', 'history'] : ['details', 'history'];
}
