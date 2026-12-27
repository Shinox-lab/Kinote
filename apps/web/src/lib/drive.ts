import type { ContentsItem, ContentsState, SpaceResponse, UsedOnResponse } from '@kinote/contracts';

// What the folder screen works out by itself: order, selection, focus, and the words it says. No React here.

export type SortBy = 'name' | 'changed' | 'size';
export type SortDir = 'asc' | 'desc';
export interface View {
  by: SortBy;
  dir: SortDir;
  layout: 'list' | 'grid';
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Pages first, then files, each in the order asked for; what is equal goes by name. */
export function sortContents<T extends Pick<ContentsItem, 'kind' | 'title' | 'changedAt' | 'sizeBytes'>>(items: readonly T[], by: SortBy, dir: SortDir): T[] {
  const sign = dir === 'asc' ? 1 : -1;
  const compare = (a: T, b: T): number =>
    by === 'changed' ? a.changedAt.localeCompare(b.changedAt) : by === 'size' ? (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0) : byName.compare(a.title, b.title);
  return [...items].sort((a, b) => (a.kind !== b.kind ? (a.kind === 'page' ? -1 : 1) : sign * compare(a, b) || byName.compare(a.title, b.title)));
}

/** A file in it is being read, or was just uploaded and its small picture is on the way: worth another look in seconds. */
export const settling = (items: readonly Pick<ContentsItem, 'kind' | 'state' | 'thumbnail' | 'changedAt'>[], now = Date.now()): boolean =>
  items.some((i) => i.state === 'reading' || (i.kind === 'file' && i.thumbnail === null && now - Date.parse(i.changedAt) < 60_000));

export interface Selection {
  ids: ReadonlySet<string>;
  /** Where a range starts: the last one chosen by itself. */
  anchor: string | null;
}
export const NOTHING: Selection = { ids: new Set(), anchor: null };

export function toggleSelected(now: Selection, id: string): Selection {
  const ids = new Set(now.ids);
  if (!ids.delete(id)) ids.add(id);
  return { ids, anchor: id };
}

/** Everything from the start of the range to `id`. The start stays, so the range can be made longer or shorter. */
export function selectRange(order: readonly string[], now: Selection, id: string): Selection {
  const from = now.anchor === null ? -1 : order.indexOf(now.anchor);
  const to = order.indexOf(id);
  if (from < 0 || to < 0) return { ids: new Set([id]), anchor: id };
  return { ids: new Set(order.slice(Math.min(from, to), Math.max(from, to) + 1)), anchor: now.anchor };
}

/** The row a key goes to from `current`, or null when it is not a key that moves. `across`: cards in a line. */
export function moveFocus(order: readonly string[], current: string | null, key: string, across = 1): string | null {
  const step = { ArrowDown: across, ArrowUp: -across, ...(across > 1 ? { ArrowRight: 1, ArrowLeft: -1 } : {}) }[key];
  if (order.length === 0 || (step === undefined && key !== 'Home' && key !== 'End')) return null;
  if (key === 'Home') return order[0]!;
  if (key === 'End') return order.at(-1)!;
  const at = current === null ? -1 : order.indexOf(current);
  if (at < 0) return order[0]!;
  return order[Math.max(0, Math.min(order.length - 1, at + step!))]!;
}

/** Which row has the focus once `gone` have left: the next one, or the last before them. */
export function afterRemoval(order: readonly string[], gone: ReadonlySet<string>): string | null {
  const last = order.reduce((at, id, i) => (gone.has(id) ? i : at), -1);
  return order[last + 1] ?? order.filter((id) => !gone.has(id)).at(-1) ?? null;
}

interface Folder {
  hasText: boolean;
  isCollection: boolean;
}
/** What of a folder's contents is listed: a collection has its pages in its table already. */
export function listed<T extends Pick<ContentsItem, 'kind'>>(folder: Pick<Folder, 'isCollection'>, items: readonly T[]): readonly T[] {
  return folder.isCollection ? items.filter((i) => i.kind === 'file') : items;
}
export function contentsShown(folder: Folder, items: readonly Pick<ContentsItem, 'kind'>[]): boolean {
  return listed(folder, items).length > 0 || (!folder.hasText && !folder.isCollection);
}

const STATE_WORD: Record<ContentsState, string | null> = {
  ok: null,
  draft: 'Draft',
  review: 'Waiting for review',
  reading: 'Reading…',
  failed: 'Not in search',
  unreadable: 'Text can’t be searched',
  rejected: 'Not approved',
  paused: 'Search is paused',
  removed: 'Removed at source',
  hidden: 'Not in search',
};
/** What a row says about its state; null when it is plainly fine. */
export const stateWord = (state: ContentsState): string | null => STATE_WORD[state];

/** "Today", "Yesterday", "12 Dec", or "12 Dec 2025". */
export function changedWhen(iso: string, now = Date.now()): string {
  const then = new Date(iso);
  const today = new Date(now);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(then)) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(then.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) });
}

/** The same inside a sentence: "deleted today". */
export const changedWhenInText = (iso: string, now = Date.now()): string => changedWhen(iso, now).replace(/^(Today|Yesterday)$/, (w) => w.toLowerCase());

type Named = { title: string };
type Refused = Named & { message: string };
const quoted = (title: string) => `“${title}”`;
const some = (list: readonly Named[]) => (list.length === 1 ? quoted(list[0]!.title) : `${list.length} items`);
/** "Services could not be moved: it belongs to your website." The first reason stands for the rest. */
function refusedText(failed: readonly Refused[], done: string): string {
  const [first] = failed;
  if (!first) return '';
  return `${first.title}${failed.length > 1 ? ` and ${failed.length - 1} more` : ''} could not be ${done}: ${first.message}.`;
}
const both = (all: string, count: number, done: string, failed: readonly Refused[]) =>
  failed.length === 0 ? all : `${count > 0 ? `${count} ${done}. ` : ''}${refusedText(failed, done)}`;

export const movedMessage = (moved: readonly Named[], failed: readonly Refused[], place: string): string =>
  both(`Moved ${some(moved)} to ${place}.`, moved.length, 'moved', failed);
export const trashedMessage = (trashed: readonly Named[], failed: readonly Refused[]): string =>
  both(`Moved ${some(trashed)} to Trash.`, trashed.length, 'deleted', failed);
export function restoredMessage(restored: readonly (Named & { place: string; waiting: boolean })[], failed: readonly Refused[]): string {
  const places = new Set(restored.map((r) => r.place));
  const waits = restored.some((r) => r.waiting)
    ? ` ${restored.length === 1 ? 'It waits for review before it is' : 'Some wait for review before they are'} in search again.`
    : '';
  return both(`Restored ${some(restored)}${places.size === 1 ? ` to ${[...places][0]}` : ''}.`, restored.length, 'restored', failed) + waits;
}

/** The pages that show something, for the middle of a sentence; null when there are none. */
export function shownOn(used: UsedOnResponse): string | null {
  const first = used.pages[0];
  if (!first) return used.hidden ? "shown on pages you can't see" : null;
  const more = used.count - 1;
  return `shown on ${quoted(first.title)}${more === 0 ? '' : more === 1 ? ' and 1 more page' : ` and ${more} more pages`}${used.hidden ? ", and pages you can't see" : ''}`;
}

/** What to ask before deleting, when more goes than what is seen: things inside, or pages that show it. Null: just do it. */
export function deleteQuestion(items: readonly Pick<ContentsItem, 'kind' | 'title' | 'itemsInside'>[], used?: UsedOnResponse | null): { title: string; notes: string[] } | null {
  const full = items.filter((i) => i.itemsInside > 0);
  const shown = used ? shownOn(used) : null;
  if (full.length === 0 && shown === null) return null;
  const one = items.length === 1 ? items[0]! : null;
  const inside = one && one.itemsInside > 0 ? (one.itemsInside === 1 ? ' and the item inside' : ` and the ${one.itemsInside} items inside`) : !one && full.length > 0 ? ' and everything inside them' : '';
  return {
    title: `Delete ${some(items)}${inside}?`,
    notes: shown === null ? [] : [`${one?.kind === 'file' ? 'It' : 'Some of this'} is ${shown}.`],
  };
}

export type ItemAction = 'open' | 'rename' | 'move' | 'download' | 'copyLink' | 'newVersion' | 'details' | 'delete';
export type Actable = Pick<ContentsItem, 'kind' | 'versionId' | 'fixed' | 'fromSource'>;

/** What the person may do with one row, or with several at once, in the order the menu has. */
export function itemActions(items: readonly Actable[], role: SpaceResponse['myRole']): ItemAction[] {
  const edits = role !== null && role !== 'viewer' && !items.some((i) => i.fixed);
  const canDownload = items.some((i) => i.kind === 'page' || i.versionId !== null);
  const [one] = items;
  if (items.length === 1 && one) {
    const all: [ItemAction, boolean][] = [
      ['open', true],
      ['rename', edits],
      ['move', edits],
      ['download', canDownload],
      ['copyLink', true],
      ['newVersion', edits && one.kind === 'file' && !one.fromSource],
      ['details', true],
      ['delete', edits],
    ];
    return all.filter(([, may]) => may).map(([action]) => action);
  }
  return [...(edits ? (['move'] as const) : []), ...(canDownload ? (['download'] as const) : []), ...(edits ? (['delete'] as const) : [])];
}

interface Spot {
  spaceId: string;
  parentId: string | null;
}
/** Whether things may go to `to`: not where they are, and not into themselves. `above`: the folders `to` is in. */
export function canGoInto(items: readonly { id: string }[], from: Spot | null, to: Spot, above: readonly string[]): boolean {
  if (from && from.spaceId === to.spaceId && from.parentId === to.parentId) return false;
  return !items.some((i) => i.id === to.parentId || above.includes(i.id));
}

/** The new name of a file: as typed, with the ending it had when none was typed. */
export function fileNameFrom(old: string, typed: string): string {
  const ending = old.lastIndexOf('.') > 0 ? old.slice(old.lastIndexOf('.')) : '';
  // ".0" of "Plan v2.0" is no ending.
  return ending === '' || /\.(?=[^.]*[a-z])[a-z0-9]{1,5}$/i.test(typed) ? typed : typed + ending;
}

type SpaceFacts = Pick<SpaceResponse, 'id' | 'kind' | 'name' | 'reviewRequired' | 'myRole'>;
/** What going to another space means, said before it happens. */
export function moveNote(from: SpaceFacts, to: SpaceFacts): string[] {
  if (from.id === to.id) return [];
  return [
    `People in ${to.name} will be able to see what you move.${from.kind === 'inbox' ? '' : ` People who are only in ${from.name} will not.`}`,
    ...(to.reviewRequired && to.myRole === 'editor' ? ['It leaves search until someone there approves it.'] : []),
  ];
}

const VIEW_KEY = 'kinote.contents-view';
const FIRST_VIEW: View = { by: 'name', dir: 'asc', layout: 'list' };

export function loadView(storage: Pick<Storage, 'getItem'> = localStorage): View {
  try {
    const v = JSON.parse(storage.getItem(VIEW_KEY) ?? 'null') as Partial<View> | null;
    const good = v && ['name', 'changed', 'size'].includes(v.by!) && ['asc', 'desc'].includes(v.dir!) && ['list', 'grid'].includes(v.layout!);
    return good ? { by: v.by!, dir: v.dir!, layout: v.layout! } : FIRST_VIEW;
  } catch {
    return FIRST_VIEW;
  }
}
export function saveView(view: View, storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(VIEW_KEY, JSON.stringify(view));
  } catch {
    // Private windows may refuse storage: the choice lasts as long as the screen.
  }
}
