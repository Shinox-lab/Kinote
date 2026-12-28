import type { Found, RecentItem, SpaceResponse } from '@kinote/contracts';
import { describe, expect, test } from 'vitest';
import { finderRows, opensFinder } from '../src/lib/finder.js';
import { resultTitle, resultsLine } from '../src/lib/search.js';

const space = (id: string, name: string, over = {}) => ({ id, name, slug: name.toLowerCase(), icon: null, kind: 'team', archivedAt: null, ...over }) as unknown as SpaceResponse;
const spaces = [space('s1', 'Docs'), space('s2', 'Legal documents'), space('s3', 'Old docs', { archivedAt: '2026-01-01T00:00:00.000Z' }), space('s4', 'Inbox', { kind: 'inbox' })];
const found = (id: string, title: string, over: Partial<Found> = {}): Found => ({ id, kind: 'page', title, icon: null, spaceId: 's1', within: 'Docs › Contracts', ...over });
const recent = [{ id: 'r1', kind: 'file', title: 'Lease.pdf', icon: null, spaceId: 's1', spaceName: 'Docs', at: '' }] as RecentItem[];

describe('finderRows', () => {
  const said = (rows: ReturnType<typeof finderRows>) => rows.map((r) => `${r.kind}: ${r.title}`);
  test('nothing typed: what was open lately', () => {
    expect(finderRows({ q: ' ', recent, found: [found('p', 'Page')], spaces })).toEqual([{ key: 'r1', kind: 'file', id: 'r1', title: 'Lease.pdf', icon: null, within: 'Docs' }]);
  });
  test('typed: spaces, then pages and files as the server ranked them, and last a search inside everything', () => {
    const rows = finderRows({ q: 'doc', recent, found: [found('p1', 'Doctor'), found('f1', 'docs.pdf', { kind: 'file' })], spaces });
    expect(said(rows)).toEqual(['space: Docs', 'space: Legal documents', 'page: Doctor', 'file: docs.pdf', 'search: Search inside everything for “doc”']);
    expect(rows[2]!.within).toBe('Docs › Contracts');
  });
  test('while the answer is on its way only what fits the new words is left of the last one', () => {
    const last = [found('p1', 'Lease 2026'), found('p2', 'Letters')];
    expect(said(finderRows({ q: 'lea', recent, found: last, late: true, spaces }))).toEqual(['page: Lease 2026', 'search: Search inside everything for “lea”']);
    expect(said(finderRows({ q: 'lea', recent, found: undefined, spaces }))).toEqual(['search: Search inside everything for “lea”']);
  });
  test('the word Inbox is never said', () => {
    const rows = finderRows({ q: 'in', recent: [], found: [found('p1', 'Invoice', { spaceId: 's4', within: 'Inbox' })], spaces });
    expect(rows.map((r) => r.within)).toEqual(['Needs a place', undefined]);
    expect(said(rows).join()).not.toContain('Inbox');
  });
});

describe('opensFinder', () => {
  const key = (over: Partial<KeyboardEvent> = {}) => ({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...over }) as KeyboardEvent;
  test('Ctrl or Cmd with K, unless it means something else there', () => {
    expect(opensFinder(key(), false, false)).toBe(true);
    expect(opensFinder(key({ ctrlKey: false, metaKey: true, key: 'K' }), false, false)).toBe(true);
    expect(opensFinder(key({ ctrlKey: false }), false, false)).toBe(false);
    expect(opensFinder(key({ shiftKey: true }), false, false)).toBe(false);
    expect(opensFinder(key({ altKey: true }), false, false)).toBe(false);
    expect(opensFinder(key({ key: 'j' }), false, false)).toBe(false);
    expect(opensFinder(key({ defaultPrevented: true }), false, false)).toBe(false);
  });
  test('words selected in a text become a link, and nothing opens over a question or a menu', () => {
    expect(opensFinder(key(), true, false)).toBe(false);
    expect(opensFinder(key(), false, true)).toBe(false);
  });
});

describe('what a result is called', () => {
  test('a file by its page, a page by the heading it is under', () => {
    expect(resultTitle({ documentKind: 'file', title: 'Lease 2026.pdf', pageFrom: 4, headingPath: [] })).toBe('Lease 2026.pdf, page 4');
    expect(resultTitle({ documentKind: 'file', title: 'Notes.txt', pageFrom: null, headingPath: ['Any'] })).toBe('Notes.txt');
    expect(resultTitle({ documentKind: 'page', title: 'Opening', pageFrom: null, headingPath: ['Shop', 'Lights'] })).toBe('Opening, under Lights');
    expect(resultTitle({ documentKind: 'page', title: 'Opening', pageFrom: null, headingPath: [] })).toBe('Opening');
    expect(resultTitle({ documentKind: 'page', title: 'Opening', pageFrom: null, headingPath: ['Opening'] })).toBe('Opening');
  });
  test('how many, in how many', () => {
    const p = (documentId: string, documentKind: 'page' | 'file' = 'page') => ({ documentId, documentKind });
    expect(resultsLine([p('a'), p('a'), p('b', 'file')])).toBe('3 results in 2 pages and files');
    expect(resultsLine([p('a')])).toBe('1 result in 1 page');
    expect(resultsLine([p('a', 'file'), p('b', 'file')])).toBe('2 results in 2 files');
    expect(resultsLine([])).toBe('Nothing was found');
  });
});
