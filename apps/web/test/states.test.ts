import type { FileDetails, PageDetails, VersionStatus } from '@kinote/contracts';
import { describe, expect, test } from 'vitest';
import { fileState, liveState, pageState, stateText, wouldLose } from '../src/lib/states.js';

const version = (status: VersionStatus, over = {}) => ({ id: `v-${status}`, number: 2, status, reviewNote: null, error: null, mimeType: 'application/pdf', ...over }) as never;
type P = Parameters<typeof pageState>[0];
const page = (over: Partial<P> = {}): P =>
  ({ badge: 'Indexed · v2', liveChangedSinceSnapshot: false, latestVersion: version('indexed'), indexedVersion: version('indexed'), reviewedByName: null, ...over }) as Pick<PageDetails, never> as P;
const open = { reviewRequired: false, canEdit: true };
const strict = { reviewRequired: true, canEdit: true };
const PAUSED = 'Saved · not indexed (indexing limit reached)';

describe('a page', () => {
  test('without review it is Saved, whether search has it already or not', () => {
    const saved = { word: 'Saved', tone: 'fine' };
    expect(pageState(page(), open)).toEqual(saved);
    expect(pageState(page({ badge: 'Indexing…', latestVersion: version('indexing') }), open)).toEqual(saved);
    expect(pageState(page({ badge: 'Saved · indexing soon', liveChangedSinceSnapshot: true }), open)).toEqual(saved);
    expect(pageState(page({ badge: 'Saved', latestVersion: null, indexedVersion: null }), open)).toEqual(saved);
    expect(stateText(pageState(page({ badge: PAUSED, latestVersion: version('indexing') }), open)!)).toBe('Saved. Search is paused: plan limit reached');
  });
  test('with review: Draft, Waiting for review, Approved, and approved with newer changes waiting', () => {
    expect(pageState(page({ badge: 'Saved', latestVersion: null, indexedVersion: null }), strict)).toMatchObject({ word: 'Saved' });
    // Just made: the server counts it as changed, but there is nothing on it to send to anyone.
    expect(pageState(page({ badge: 'Saved', latestVersion: null, indexedVersion: null, liveChangedSinceSnapshot: true }), strict)).toEqual({ word: 'Saved', tone: 'fine' });
    expect(pageState(page({ badge: 'Saved · not indexed (awaiting approval)', latestVersion: null, indexedVersion: null }), strict)).toEqual({ word: 'Draft', tone: 'quiet', next: 'send' });
    expect(pageState(page({ liveChangedSinceSnapshot: true }), strict)).toMatchObject({ word: 'Draft', next: 'send' });
    expect(pageState(page({ latestVersion: version('pending_review'), indexedVersion: null }), strict)).toEqual({ word: 'Waiting for review', tone: 'wait' });
    expect(pageState(page(), strict)).toEqual({ word: 'Approved', tone: 'fine' });
    expect(pageState(page({ latestVersion: version('indexing'), indexedVersion: null }), strict)).toMatchObject({ word: 'Approved' });
    expect(pageState(page({ latestVersion: version('pending_review') }), strict)).toEqual({ word: 'Approved · changes waiting for review', tone: 'wait' });
  });
  test('changed again after it was sent: it can be sent again', () => {
    expect(pageState(page({ latestVersion: version('pending_review'), indexedVersion: null, liveChangedSinceSnapshot: true }), strict)).toMatchObject({ word: 'Waiting for review', next: 'send' });
  });
  test('Not approved says who and why, and still does while the next draft is written', () => {
    const turned = page({ badge: 'Not indexed · v2 rejected', latestVersion: version('rejected', { reviewNote: 'The number is wrong.' }), reviewedByName: 'Rae' });
    expect(stateText(pageState(turned, strict)!)).toBe('Not approved. Rae: “The number is wrong.”');
    expect(pageState(turned, strict)).toMatchObject({ tone: 'bad' });
    expect(pageState({ ...turned, liveChangedSinceSnapshot: true }, strict)).toEqual({ word: 'Draft', tone: 'quiet', note: 'Not approved last time. Rae: “The number is wrong.”', next: 'send' });
    expect(stateText(pageState({ ...turned, latestVersion: version('rejected') }, strict)!)).toBe('Not approved by Rae');
    expect(stateText(pageState({ ...turned, latestVersion: version('rejected'), reviewedByName: null }, strict)!)).toBe('Not approved');
  });
  test('failed, and taken out of search', () => {
    expect(pageState(page({ badge: 'Index failed', latestVersion: version('failed') }), open)).toEqual({ word: 'Saved, but not in search', tone: 'bad', next: 'tryAgain' });
    expect(pageState(page({ badge: 'Withdrawn', latestVersion: version('withdrawn'), indexedVersion: null }), open)).toEqual({ word: 'Not in search', tone: 'quiet' });
  });
  test('a reader is told no draft, no review and no reviewer', () => {
    const reader = { reviewRequired: true, canEdit: false };
    for (const status of ['pending_review', 'rejected', 'failed', 'indexing'] as const) {
      expect(pageState(page({ latestVersion: version(status, { reviewNote: 'No.' }), reviewedByName: 'Rae', liveChangedSinceSnapshot: true }), reader)).toBeNull();
    }
    expect(pageState(page(), reader)).toEqual({ word: 'Approved', tone: 'fine' });
    expect(pageState(page(), { reviewRequired: false, canEdit: false })).toBeNull();
    expect(pageState(page({ badge: 'Withdrawn', latestVersion: version('withdrawn'), indexedVersion: null }), reader)).toMatchObject({ word: 'Not in search' });
  });
});

describe('while someone types', () => {
  const saved = { word: 'Saved', tone: 'fine' } as const;
  const live = { access: 'write', connection: 'connected', unsaved: false } as const;
  test('Saving…, then what it is; without a connection never Saved', () => {
    expect(liveState(saved, live)).toBe(saved);
    expect(liveState(saved, { ...live, unsaved: true })).toEqual({ word: 'Saving…', tone: 'quiet' });
    expect(liveState(saved, { ...live, connection: 'connecting', unsaved: true })).toMatchObject({ word: 'Saving…' });
    expect(liveState(saved, { ...live, connection: 'offline' })).toEqual({ word: 'Offline: your changes are kept here', tone: 'bad' });
    expect(liveState(saved, { ...live, connection: 'offline', unsaved: true })).toMatchObject({ word: 'Offline: your changes are kept here' });
  });
  test('a reader has no changes to keep', () => {
    expect(liveState(null, { ...live, access: 'read', connection: 'offline' })).toBeNull();
  });
  test('what was typed and may no longer be saved is never called Saved', () => {
    const refused = { word: 'Not saved', tone: 'bad' };
    expect(liveState(saved, { ...live, access: 'read', unsaved: true })).toEqual(refused);
    expect(liveState(null, { ...live, access: 'read', connection: 'connecting', unsaved: true })).toEqual(refused);
  });
  test('leaving would lose it only while it is not on its way', () => {
    expect(wouldLose({ ...live, unsaved: true })).toBe(false);
    expect(wouldLose({ ...live, connection: 'offline', unsaved: true })).toBe(true);
    expect(wouldLose({ ...live, connection: 'connecting', unsaved: true })).toBe(true);
    expect(wouldLose({ ...live, access: 'read', unsaved: true })).toBe(true);
    expect(wouldLose({ ...live, connection: 'offline' })).toBe(false);
  });
});

type F = Parameters<typeof fileState>[0];
const file = (status: VersionStatus | null, over: Partial<F> = {}, more = {}): F =>
  ({
    badge: '',
    placement: 'pinned',
    sourceDeletedAt: null,
    latestVersion: status && version(status, more),
    indexedVersion: status === 'indexed' ? version('indexed', more) : null,
    publishedVersion: status === 'indexed' ? version('indexed', more) : null,
    reviewedByName: null,
    ...over,
  }) as Pick<FileDetails, never> as F;

describe('a file', () => {
  const text = (f: F, o = open) => stateText(fileState(f, o)!);
  test('the words of the table', () => {
    expect(text(file('indexed'))).toBe('Saved');
    expect(text(file('indexing'))).toBe('Saved');
    expect(text(file('extracting'))).toBe('Saved. Its text is being read');
    expect(text(file('indexing', { badge: 'Not indexed (indexing limit reached)' }))).toBe('Saved. Search is paused: plan limit reached');
    expect(text(file('indexed'), strict)).toBe('Approved');
    expect(text(file('pending_review'), strict)).toBe('Waiting for review');
    expect(text(file('pending_review', { indexedVersion: version('indexed') }), strict)).toBe('Approved · changes waiting for review');
    expect(text(file('rejected', { reviewedByName: 'Rae' }, { reviewNote: 'Blurred.' }), strict)).toBe('Not approved. Rae: “Blurred.”');
    expect(text(file('indexed', { badge: 'Removed at source', placement: 'synced', sourceDeletedAt: '2026-12-01T00:00:00.000Z' }))).toBe('Removed at source');
  });
  test('what went wrong, and the one thing to do about it', () => {
    expect(fileState(file('failed', { badge: 'Index failed' }), open)).toEqual({ word: 'Saved, but not in search', tone: 'bad', next: 'tryAgain' });
    expect(fileState(file('failed', { badge: 'Indexed · v1, v2 failed to index' }), open)).toMatchObject({ word: 'Saved, but not in search' });
    const unread = fileState(file('failed', { badge: 'Extraction failed' }, { error: 'Extraction failed after 1 attempt: The file is protected by a password.' }), open);
    expect(unread).toMatchObject({ next: 'tryAgain', tone: 'bad' });
    expect(stateText(unread!)).toBe('Saved. Its text can’t be searched. The file is protected by a password.');
    expect(text(file('failed', { badge: 'Indexed · v1, v2 could not be read' }))).toBe('Saved. Its text can’t be searched');
    expect(fileState(file('withdrawn', { badge: 'Withdrawn' }), open)).toEqual({ word: 'Not in search', tone: 'quiet', next: 'putBack' });
  });
  test('its source took it away: there is nothing to put back', () => {
    const gone = fileState(file('withdrawn', { badge: 'Withdrawn', sourceDeletedAt: '2026-12-01T00:00:00.000Z' }), open)!;
    expect(stateText(gone)).toBe('Not in search. The source that sent this file has removed it');
    expect(gone.next).toBeUndefined();
  });
  test('no text in it: said of a document, not of a picture', () => {
    expect(text(file('stored'))).toBe('Saved. There is no text in it to search');
    expect(text(file('stored', {}, { mimeType: 'image/png' }))).toBe('Saved');
  });
  test('a reader is told only what concerns them', () => {
    const reader = { reviewRequired: true, canEdit: false };
    for (const status of ['pending_review', 'rejected', 'failed', 'extracting', 'stored'] as const) expect(fileState(file(status), reader)).toBeNull();
    expect(fileState(file('withdrawn', { badge: 'Withdrawn' }), reader)).toEqual({ word: 'Not in search', tone: 'quiet' });
  });
});
