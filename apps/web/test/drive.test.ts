import { describe, expect, test } from 'vitest';
import type { ContentsItem, SpaceResponse } from '@kinote/contracts';
import {
  afterRemoval,
  canGoInto,
  changedWhen,
  changedWhenInText,
  contentsShown,
  deleteQuestion,
  fileNameFrom,
  itemActions,
  listed,
  loadView,
  moveFocus,
  moveNote,
  movedMessage,
  restoredMessage,
  saveView,
  selectRange,
  shownOn,
  settling,
  sortContents,
  stateWord,
  toggleSelected,
  trashedMessage,
} from '../src/lib/drive.js';

const item = (title: string, o: Partial<ContentsItem> = {}): ContentsItem => ({
  id: title,
  kind: 'file',
  title,
  icon: null,
  hasText: true,
  itemsInside: 0,
  inText: false,
  state: 'ok',
  changedAt: '2026-12-01T00:00:00.000Z',
  changedBy: null,
  versionId: 'v',
  sizeBytes: 1,
  contentHash: null,
  fixed: false,
  fromSource: false,
  isCollection: false,
  thumbnail: 'none',
  ...o,
});
const page = (title: string, o: Partial<ContentsItem> = {}) => item(title, { kind: 'page', versionId: null, sizeBytes: null, ...o });
const used = (titles: string[], hidden = false) => ({ pages: titles.map((title) => ({ id: title, title, icon: null, spaceId: 's', spaceName: 'S' })), count: titles.length, hidden });
const names = (items: readonly { title: string }[]) => items.map((i) => i.title);

test('a folder is looked at again soon while a file in it is being read, or its small picture is being made', () => {
  const now = Date.parse('2026-12-28T10:00:00.000Z');
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  expect(settling([item('a.txt'), page('b', { thumbnail: null, changedAt: ago(1) })], now)).toBe(false);
  expect(settling([item('a.pdf', { state: 'reading' })], now)).toBe(true);
  expect(settling([item('a.png', { thumbnail: null, changedAt: ago(20) })], now)).toBe(true);
  // One from long ago gets its picture in the background: nobody waits for it.
  expect(settling([item('a.png', { thumbnail: null, changedAt: ago(120) })], now)).toBe(false);
});

describe('the order of a folder', () => {
  const mixed = [
    item('Menu 10.pdf', { sizeBytes: 5, changedAt: '2026-12-03T00:00:00.000Z' }),
    page('Zebra', { changedAt: '2026-12-01T00:00:00.000Z' }),
    item('menu 2.pdf', { sizeBytes: 9, changedAt: '2026-12-01T00:00:00.000Z' }),
    page('apple', { changedAt: '2026-12-02T00:00:00.000Z' }),
  ];

  test('by name: 2 comes before 10, capitals make no difference, pages come first', () => {
    expect(names(sortContents(mixed, 'name', 'asc'))).toEqual(['apple', 'Zebra', 'menu 2.pdf', 'Menu 10.pdf']);
  });
  test('pages stay first in every order', () => {
    expect(names(sortContents(mixed, 'name', 'desc'))).toEqual(['Zebra', 'apple', 'Menu 10.pdf', 'menu 2.pdf']);
    expect(names(sortContents(mixed, 'changed', 'desc'))).toEqual(['apple', 'Zebra', 'Menu 10.pdf', 'menu 2.pdf']);
    expect(names(sortContents(mixed, 'size', 'desc'))).toEqual(['apple', 'Zebra', 'menu 2.pdf', 'Menu 10.pdf']);
  });
  test('the list it is given stays as it was', () => {
    const before = names(mixed);
    sortContents(mixed, 'name', 'asc');
    expect(names(mixed)).toEqual(before);
  });
});

describe('selecting', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  const none = { ids: new Set<string>(), anchor: null };

  test('one more, and one less', () => {
    const one = toggleSelected(none, 'b');
    expect([...one.ids]).toEqual(['b']);
    const two = toggleSelected(one, 'd');
    expect([...two.ids]).toEqual(['b', 'd']);
    expect([...toggleSelected(two, 'b').ids]).toEqual(['d']);
  });
  test('a range runs from the last one chosen, either way, and can be changed from the same start', () => {
    const start = toggleSelected(none, 'c');
    const down = selectRange(order, start, 'e');
    expect([...down.ids].sort()).toEqual(['c', 'd', 'e']);
    expect([...selectRange(order, down, 'a').ids].sort()).toEqual(['a', 'b', 'c']);
  });
  test('a range with no start, or one that has gone, is that row alone', () => {
    expect([...selectRange(order, none, 'c').ids]).toEqual(['c']);
    expect([...selectRange(order, { ids: new Set(['x']), anchor: 'x' }, 'c').ids]).toEqual(['c']);
  });
});

describe('moving the focus', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  test('in a list', () => {
    expect(moveFocus(order, 'b', 'ArrowDown')).toBe('c');
    expect(moveFocus(order, 'a', 'ArrowUp')).toBe('a');
    expect(moveFocus(order, 'b', 'End')).toBe('e');
    expect(moveFocus(order, 'e', 'Home')).toBe('a');
    expect(moveFocus(order, null, 'ArrowDown')).toBe('a');
    expect(moveFocus(order, 'b', 'ArrowRight')).toBeNull();
    expect(moveFocus(order, 'b', 'x')).toBeNull();
    expect(moveFocus([], null, 'ArrowDown')).toBeNull();
  });
  test('in a grid of three across', () => {
    expect(moveFocus(order, 'a', 'ArrowDown', 3)).toBe('d');
    expect(moveFocus(order, 'a', 'ArrowRight', 3)).toBe('b');
    expect(moveFocus(order, 'd', 'ArrowUp', 3)).toBe('a');
    expect(moveFocus(order, 'c', 'ArrowDown', 3)).toBe('e');
  });
  test('after some are gone: the one after them, or the one before at the end', () => {
    expect(afterRemoval(order, new Set(['b', 'c']))).toBe('d');
    expect(afterRemoval(order, new Set(['d', 'e']))).toBe('c');
    expect(afterRemoval(order, new Set(order))).toBeNull();
  });
});

describe('what a page shows of its contents', () => {
  test('a plain folder always, a page with text only when something is in it', () => {
    expect(contentsShown({ hasText: false, isCollection: false }, [])).toBe(true);
    expect(contentsShown({ hasText: true, isCollection: false }, [])).toBe(false);
    expect(contentsShown({ hasText: true, isCollection: false }, [item('a')])).toBe(true);
  });
  test('a collection lists only its files', () => {
    const table = { hasText: false, isCollection: true };
    expect(names(listed(table, [page('Row'), item('Price list.pdf')]))).toEqual(['Price list.pdf']);
    expect(contentsShown(table, [page('Row')])).toBe(false);
    expect(contentsShown(table, [item('Price list.pdf')])).toBe(true);
  });
});

describe('words', () => {
  test('a row says its state only when it is not plainly fine', () => {
    expect(stateWord('ok')).toBeNull();
    expect(stateWord('review')).toBe('Waiting for review');
    expect(stateWord('reading')).toBe('Reading…');
    expect(stateWord('failed')).toBe('Not in search');
    expect(stateWord('hidden')).toBe('Not in search');
    expect(stateWord('draft')).toBe('Draft');
  });
  test('when something changed: a time today, then a day', () => {
    const now = new Date(2026, 11, 28, 15, 0).getTime();
    const at = (y: number, m: number, d: number, h = 9) => changedWhen(new Date(y, m, d, h).toISOString(), now);
    expect(at(2026, 11, 28)).toBe('Today');
    expect(at(2026, 11, 27, 23)).toBe('Yesterday');
    expect(at(2026, 11, 12)).toMatch(/12/);
    expect(at(2026, 11, 12)).not.toMatch(/2026/);
    expect(at(2025, 11, 12)).toMatch(/2025/);
  });
  test('after a move', () => {
    const moved = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `T${i}` }));
    const refused = [{ title: 'Services', message: 'it belongs to your website' }];
    expect(movedMessage(moved(1), [], 'Contracts')).toBe('Moved “T0” to Contracts.');
    expect(movedMessage(moved(3), [], 'Contracts')).toBe('Moved 3 items to Contracts.');
    expect(movedMessage(moved(2), refused, 'Contracts')).toBe('2 moved. Services could not be moved: it belongs to your website.');
    expect(movedMessage([], refused, 'Contracts')).toBe('Services could not be moved: it belongs to your website.');
    const many = [...refused, { title: 'Hours', message: 'it belongs to your website' }];
    expect(movedMessage([], many, 'Contracts')).toBe('Services and 1 more could not be moved: it belongs to your website.');
  });
  test('after a delete, and after a restore', () => {
    expect(trashedMessage([{ title: 'Menu.pdf' }], [])).toBe('Moved “Menu.pdf” to Trash.');
    expect(trashedMessage([{ title: 'a' }, { title: 'b' }], [])).toBe('Moved 2 items to Trash.');
    expect(trashedMessage([], [{ title: 'Services', message: 'it belongs to your website' }])).toBe('Services could not be deleted: it belongs to your website.');
    const back = (title: string, o = {}) => ({ title, place: 'Contracts', waiting: false, ...o });
    expect(restoredMessage([back('Menu.pdf')], [])).toBe('Restored “Menu.pdf” to Contracts.');
    expect(restoredMessage([back('a'), back('b')], [])).toBe('Restored 2 items to Contracts.');
    expect(restoredMessage([back('a'), back('b', { place: 'Docs' })], [])).toBe('Restored 2 items.');
    expect(restoredMessage([back('a', { waiting: true })], [])).toBe('Restored “a” to Contracts. It waits for review before it is in search again.');
  });
});

describe('asking before a delete', () => {
  test('nothing to ask for a file or an empty folder', () => {
    expect(deleteQuestion([item('a'), page('b')])).toBeNull();
  });
  test('a folder with contents', () => {
    expect(deleteQuestion([page('Contracts', { itemsInside: 12 })])).toEqual({ title: 'Delete “Contracts” and the 12 items inside?', notes: [] });
    expect(deleteQuestion([page('Contracts', { itemsInside: 1 })])?.title).toBe('Delete “Contracts” and the item inside?');
    expect(deleteQuestion([page('A', { itemsInside: 2 }), item('b')])?.title).toBe('Delete 2 items and everything inside them?');
  });
  test('a file that pages show', () => {
    expect(deleteQuestion([item('Lease.pdf')], used(['Contracts']))).toEqual({ title: 'Delete “Lease.pdf”?', notes: ['It is shown on “Contracts”.'] });
    expect(deleteQuestion([item('a'), item('b')], used(['Contracts', 'Rent']))?.notes).toEqual(['Some of this is shown on “Contracts” and 1 more page.']);
    expect(deleteQuestion([page('A', { itemsInside: 2 })], used(['Contracts']))?.notes).toEqual(['Some of this is shown on “Contracts”.']);
    expect(deleteQuestion([item('a')], used([]))).toBeNull();
  });
  test('where something is shown, in words', () => {
    expect(shownOn(used([]))).toBeNull();
    expect(shownOn(used(['A']))).toBe('shown on “A”');
    expect(shownOn(used(['A', 'B', 'C']))).toBe('shown on “A” and 2 more pages');
    expect(shownOn({ ...used(['A']), count: 41 })).toBe('shown on “A” and 40 more pages');
    expect(shownOn(used(['A', 'B'], true))).toBe("shown on “A” and 1 more page, and pages you can't see");
    expect(shownOn(used([], true))).toBe("shown on pages you can't see");
  });
});

describe('what may be done with a row', () => {
  const labels = (items: ContentsItem[], role: 'viewer' | 'editor') => itemActions(items, role);
  test('a viewer may open, download and copy a link', () => {
    expect(labels([item('a')], 'viewer')).toEqual(['open', 'download', 'copyLink', 'details']);
    expect(labels([item('a', { versionId: null })], 'viewer')).toEqual(['open', 'copyLink', 'details']);
  });
  test('an editor, on one file, one page and several', () => {
    expect(labels([item('a')], 'editor')).toEqual(['open', 'rename', 'move', 'download', 'copyLink', 'newVersion', 'details', 'delete']);
    expect(labels([page('a')], 'editor')).toEqual(['open', 'rename', 'move', 'download', 'copyLink', 'details', 'delete']);
    expect(labels([page('a'), item('b')], 'editor')).toEqual(['move', 'download', 'delete']);
  });
  test('a partner’s fixed folder stays; a source keeps its file up to date itself', () => {
    expect(labels([page('a', { fixed: true })], 'editor')).toEqual(['open', 'download', 'copyLink', 'details']);
    expect(labels([page('a', { fixed: true }), item('b')], 'editor')).toEqual(['download']);
    expect(labels([item('a', { fromSource: true })], 'editor')).not.toContain('newVersion');
  });
});

describe('where a row may go', () => {
  const items = [{ id: 'folder' }, { id: 'file' }];
  const from = { spaceId: 's', parentId: 'here' };
  test('not where it is, not into itself or below itself', () => {
    expect(canGoInto(items, from, { spaceId: 's', parentId: 'here' }, [])).toBe(false);
    expect(canGoInto(items, from, { spaceId: 's', parentId: 'folder' }, [])).toBe(false);
    expect(canGoInto(items, from, { spaceId: 's', parentId: 'deep' }, ['mid', 'folder'])).toBe(false);
    expect(canGoInto(items, from, { spaceId: 's', parentId: 'other' }, ['top'])).toBe(true);
    expect(canGoInto(items, from, { spaceId: 't', parentId: null }, [])).toBe(true);
  });
  test('what a move means for others is said first', () => {
    const space = (o = {}) => ({ id: 's', kind: 'normal' as SpaceResponse['kind'], name: 'Docs', reviewRequired: false, myRole: 'editor' as const, ...o });
    expect(moveNote(space(), space())).toEqual([]);
    expect(moveNote(space(), space({ id: 't', name: 'Clinic' }))).toEqual(['People in Clinic will be able to see what you move. People who are only in Docs will not.']);
    const review = moveNote(space(), space({ id: 't', name: 'Clinic', reviewRequired: true }));
    expect(review[1]).toBe('It leaves search until someone there approves it.');
    expect(moveNote(space(), space({ id: 't', name: 'Clinic', reviewRequired: true, myRole: 'reviewer' }))).toHaveLength(1);
  });
  test('what had no place yet was seen by nobody else', () => {
    const facts = { id: 's', kind: 'inbox' as const, name: 'Needs a place', reviewRequired: false, myRole: 'editor' as const };
    expect(moveNote(facts, { ...facts, id: 't', kind: 'normal' as SpaceResponse['kind'], name: 'Clinic' })).toEqual(['People in Clinic will be able to see what you move.']);
  });
});

describe('the view a person chose', () => {
  test('is kept, and nonsense is not', () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    expect(loadView(storage)).toEqual({ by: 'name', dir: 'asc', layout: 'list' });
    saveView({ by: 'size', dir: 'desc', layout: 'grid' }, storage);
    expect(loadView(storage)).toEqual({ by: 'size', dir: 'desc', layout: 'grid' });
    kept.set([...kept.keys()][0]!, '{"by":"evil"}');
    expect(loadView(storage)).toEqual({ by: 'name', dir: 'asc', layout: 'list' });
  });
});

test('a file keeps its ending when a new name is typed without one', () => {
  expect(fileNameFrom('Policy.txt', 'Policies 2026')).toBe('Policies 2026.txt');
  expect(fileNameFrom('Plan.pdf', 'Plan v2.0')).toBe('Plan v2.0.pdf');
  expect(fileNameFrom('Plan.pdf', 'Plan.PDF')).toBe('Plan.PDF');
  expect(fileNameFrom('notes.txt', 'notes.md')).toBe('notes.md');
  expect(fileNameFrom('README', 'Read me')).toBe('Read me');
  expect(fileNameFrom('.env', 'settings')).toBe('settings');
});

test('in a sentence a day has no capital', () => {
  const now = new Date(2026, 11, 28, 9).getTime();
  expect(changedWhenInText(new Date(2026, 11, 28, 8).toISOString(), now)).toBe('today');
  expect(changedWhenInText(new Date(2026, 11, 27, 8).toISOString(), now)).toBe('yesterday');
  expect(changedWhenInText(new Date(2026, 11, 2, 8).toISOString(), now)).toBe(changedWhen(new Date(2026, 11, 2, 8).toISOString(), now));
});
