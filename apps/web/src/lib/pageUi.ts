import type { PageWidth } from '@kinote/contracts';
import { useEffect, useRef, useSyncExternalStore } from 'react';

// The page just made from a "+" starts with its title in edit mode, once. A module
// flag keeps the address clean: a reload opens it as a normal page.
let titleEditFor: string | null = null;

/** Marks a freshly made page as the one to open with its title being edited. */
export function startWithTitleEdit(pageId: string): void {
  titleEditFor = pageId;
}

/** Whether this page was just made and should start with its title being edited. */
export function startsWithTitleEdit(pageId: string): boolean {
  return titleEditFor === pageId;
}

/** Drops the mark; returns whether it belonged to this page. */
export function takeTitleEdit(pageId: string): boolean {
  const fresh = titleEditFor === pageId;
  titleEditFor = null;
  return fresh;
}

/** The title of a screen, the same on every one. */
export const TITLE = 'text-[26px] font-semibold leading-[1.12] tracking-[-0.024em] text-fg md:text-[2.125rem]';

/** The two widths a screen has: one to read at, and all there is. */
export const READING = 'mx-auto w-full max-w-[720px]';
export type ReadAt = Exclude<PageWidth, 'wide'>;

/** The column of a page: reading, unless the person chose to have it full. */
export function pageWidthClass(width: ReadAt): string {
  return width === 'full' ? 'w-full' : READING;
}

export const PAGE_WIDTH_OPTIONS: ReadonlyArray<{ value: ReadAt; label: string }> = [
  { value: 'default', label: 'Reading' },
  { value: 'full', label: 'Full' },
];

/** localStorage key for the one width every page reads at. */
export const PAGE_WIDTH_KEY = 'lw-page-width';

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The remembered width; reading when nothing usable is stored or storage is unavailable. */
export function loadPageWidth(storage: Pick<Storage, 'getItem'> | undefined = browserStorage()): ReadAt {
  try {
    const stored = storage?.getItem(PAGE_WIDTH_KEY);
    // "Wide" was one of three widths once.
    return stored === 'full' || stored === 'wide' ? 'full' : 'default';
  } catch {
    return 'default';
  }
}

/** Remembers the width for every page; never throws (a private window or blocked storage just forgets it). */
export function savePageWidth(width: ReadAt, storage: Pick<Storage, 'setItem'> | undefined = browserStorage()): void {
  try {
    storage?.setItem(PAGE_WIDTH_KEY, width);
  } catch {
    // The choice still applies to this visit.
  }
}

// One width for every page, shared by the page and the account menu.
let width: ReadAt | null = null;
const widthListeners = new Set<() => void>();

export function getPageWidth(): ReadAt {
  return (width ??= loadPageWidth());
}

export function setPageWidth(next: ReadAt): void {
  if (getPageWidth() === next) return;
  width = next;
  savePageWidth(next);
  for (const listener of [...widthListeners]) listener();
}

function subscribePageWidth(listener: () => void): () => void {
  widthListeners.add(listener);
  return () => void widthListeners.delete(listener);
}

/** The width every page reads at, re-rendering when the account menu changes it. */
export function usePageWidth(): ReadAt {
  return useSyncExternalStore(subscribePageWidth, getPageWidth, () => 'default');
}

/**
 * Calls `refetch` whenever `value` changes after it was first seen (undefined while loading is not a value). The page
 * screen passes the polled count of unindexed changes, so the page and its status chip follow edits made in this
 * tab or another one, and indexing that happened by itself, without a reload.
 */
export function useRefetchWhenChanged(value: number | undefined, refetch: () => void): void {
  const seen = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (value === undefined) return;
    const before = seen.current;
    seen.current = value;
    if (before !== undefined && before !== value) refetch();
  }, [value]);
}
