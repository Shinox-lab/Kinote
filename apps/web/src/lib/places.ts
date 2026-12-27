import type { SpaceResponse } from '@kinote/contracts';

/** A space, or a folder in one, that things can go to. */
export interface Place {
  spaceId: string;
  parentId: string | null;
  name: string;
  /** The space and folders above it, in words; empty for a space. */
  within: string;
}

const KEY = 'kinote.places.';
const KEPT = 4;

/** Where this person last put things in this workspace, newest first. */
export function recentPlaces(tenantId: string, storage: Pick<Storage, 'getItem'> = localStorage): Place[] {
  try {
    const list: unknown = JSON.parse(storage.getItem(KEY + tenantId) ?? '[]');
    return Array.isArray(list) ? list.filter((p): p is Place => typeof p?.spaceId === 'string' && typeof p?.name === 'string' && (p.parentId === null || typeof p.parentId === 'string')) : [];
  } catch {
    return [];
  }
}

export function rememberPlace(tenantId: string, place: Place, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): void {
  const rest = recentPlaces(tenantId, storage).filter((p) => p.spaceId !== place.spaceId || p.parentId !== place.parentId);
  try {
    storage.setItem(KEY + tenantId, JSON.stringify([place, ...rest].slice(0, KEPT)));
  } catch {
    // Private windows may refuse storage: the list is a convenience.
  }
}

/** What a person's things that are in no space yet are listed under. Underneath they are in the Inbox, a word nobody sees. */
export const NEEDS_PLACE = 'Needs a place';

/** The spaces as the console shows them. The Inbox stays in the list, so that what is in it can be opened. */
export function namedSpaces<T extends Pick<SpaceResponse, 'kind' | 'name'>>(spaces: T[]): T[] {
  return spaces.map((s) => (s.kind === 'inbox' ? { ...s, name: NEEDS_PLACE } : s));
}

/** The spaces to list or choose from. */
export function realSpaces<T extends Pick<SpaceResponse, 'kind'>>(spaces: readonly T[] | undefined): T[] {
  return (spaces ?? []).filter((s) => s.kind !== 'inbox');
}

/** The spaces a person may put things in. Their own unplaced things are not a space to choose. */
export function writableSpaces<T extends Pick<SpaceResponse, 'kind' | 'myRole' | 'archivedAt'>>(spaces: readonly T[] | undefined): T[] {
  return realSpaces(spaces).filter((s) => s.archivedAt === null && s.myRole !== null && s.myRole !== 'viewer');
}
