import type { Found, RecentItem, SpaceResponse } from '@kinote/contracts';
import { NEEDS_PLACE, realSpaces } from './places.js';

// What Ctrl/Cmd+K lists, and when it opens.

export interface FinderRow {
  key: string;
  kind: 'space' | 'page' | 'file' | 'search';
  /** Absent for the search itself. */
  id?: string;
  title: string;
  icon: string | null;
  /** Where it is. */
  within?: string;
}

const SPACES_MOST = 4;
const has = (title: string, words: string) => title.toLowerCase().includes(words.toLowerCase());

/** `late`: `found` answers the words before these. */
export function finderRows({ q, recent, found, late = false, spaces }: { q: string; recent: readonly RecentItem[]; found: readonly Found[] | undefined; late?: boolean; spaces: readonly SpaceResponse[] }): FinderRow[] {
  const words = q.trim();
  const unplaced = new Set(spaces.filter((s) => s.kind === 'inbox').map((s) => s.id));
  const row = (i: Pick<Found, 'id' | 'kind' | 'title' | 'icon' | 'spaceId' | 'within'>): FinderRow => ({
    key: i.id,
    kind: i.kind,
    id: i.id,
    title: i.title,
    icon: i.icon,
    within: unplaced.has(i.spaceId) ? NEEDS_PLACE : i.within,
  });
  if (!words) return recent.map((r) => row({ ...r, within: r.spaceName }));
  const begins = (s: SpaceResponse) => (s.name.toLowerCase().startsWith(words.toLowerCase()) ? 0 : 1);
  return [
    ...realSpaces(spaces)
      .filter((s) => s.archivedAt === null && has(s.name, words))
      .sort((a, b) => begins(a) - begins(b))
      .slice(0, SPACES_MOST)
      .map((s): FinderRow => ({ key: s.id, kind: 'space', id: s.id, title: s.name, icon: null, within: 'Space' })),
    ...(found ?? []).filter((f) => !late || has(f.title, words)).map(row),
    { key: 'search', kind: 'search', title: `Search inside everything for “${words}”`, icon: null },
  ];
}

/** Ctrl or Cmd with K opens it, but in a text with words selected that makes a link, and nothing opens over a question or a menu. */
export function opensFinder(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>, wordsSelected: boolean, layerOpen: boolean): boolean {
  return e.ctrlKey !== e.metaKey && !e.altKey && !e.shiftKey && !e.defaultPrevented && e.key.toLowerCase() === 'k' && !wordsSelected && !layerOpen;
}

/** The keys as this computer has them. */
export const FINDER_KEYS = /Mac|iP(hone|ad)/.test(globalThis.navigator?.platform ?? '') ? '⌘K' : 'Ctrl K';
