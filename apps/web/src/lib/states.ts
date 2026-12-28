import type { FileDetails, PageDetails, VersionStatus } from '@kinote/contracts';
import type { ConnectionState } from './collab.js';

// The one place that says in words how a page or a file stands. The server's
// states stay as they are; a person reads these. Someone who can only read is
// not told of drafts, reviews, reviewers or failures: null means "say nothing".

export interface State {
  word: string;
  tone: 'fine' | 'wait' | 'bad' | 'quiet';
  note?: string;
  /** The one thing to do about it. */
  next?: 'tryAgain' | 'send' | 'putBack';
}
interface Reader {
  reviewRequired: boolean;
  canEdit: boolean;
}

const PAUSED = 'Search is paused: plan limit reached';
const limitReached = (badge: string) => badge.includes('indexing limit reached');
const NOT_IN_SEARCH: State = { word: 'Not in search', tone: 'quiet' };
const FAILED: State = { word: 'Saved, but not in search', tone: 'bad', next: 'tryAgain' };

/** The state as one line of text. */
export const stateText = ({ word, note }: State): string => (note ? `${word}. ${note}` : word);

/** Waiting for a reviewer: of something approved before, only the changes wait. */
const waiting = (approvedBefore: boolean): State => ({ word: approvedBefore ? 'Approved · changes waiting for review' : 'Waiting for review', tone: 'wait' });

function turnedDown(note: string | null, by: string | null, start = 'Not approved'): Pick<State, 'word' | 'note'> {
  if (note) return { word: start, note: by ? `${by}: “${note}”` : `“${note}”` };
  return { word: by ? `${start} by ${by}` : start };
}

const settled = (reviewRequired: boolean, paused: boolean): State => ({
  word: reviewRequired ? 'Approved' : 'Saved',
  tone: 'fine',
  ...(paused ? { note: PAUSED } : {}),
});

export function pageState(
  page: Pick<PageDetails, 'badge' | 'liveChangedSinceSnapshot' | 'latestVersion' | 'indexedVersion' | 'reviewedByName'>,
  { reviewRequired, canEdit }: Reader
): State | null {
  const { badge, liveChangedSinceSnapshot: changed, latestVersion: latest, indexedVersion: indexed } = page;
  const status = latest?.status;
  if (status === 'withdrawn' && !changed) return NOT_IN_SEARCH;
  if (!canEdit) return reviewRequired && status === 'indexed' && !changed ? settled(true, false) : null;
  if (status === 'failed') return FAILED;
  if (status === 'pending_review') return { ...waiting(indexed !== null), ...(changed ? { next: 'send' as const } : {}) };
  if (status === 'rejected' && !changed) return { ...turnedDown(latest!.reviewNote, page.reviewedByName), tone: 'bad' };
  // Nothing was ever written on it.
  if (!latest && badge === 'Saved') return settled(false, false);
  if (reviewRequired && (changed || !latest)) {
    if (status !== 'rejected') return { word: 'Draft', tone: 'quiet', next: 'send' };
    const last = turnedDown(latest!.reviewNote, page.reviewedByName, 'Not approved last time');
    return { word: 'Draft', tone: 'quiet', note: last.note ? `${last.word}. ${last.note}` : last.word, next: 'send' };
  }
  return settled(reviewRequired, limitReached(badge));
}

/** What the page says while it is open: the text is only "Saved" once the server has every letter of it. */
export function liveState(standing: State | null, live: { access: 'read' | 'write'; connection: ConnectionState; unsaved: boolean }): State | null {
  if (live.access === 'read') return live.unsaved ? { word: 'Not saved', tone: 'bad' } : standing;
  if (live.connection === 'offline') return { word: 'Offline: your changes are kept here', tone: 'bad' };
  return live.unsaved ? { word: 'Saving…', tone: 'quiet' } : standing;
}

/** What a page asks with before someone leaves it. */
export const NOT_SENT = 'What you typed here has not reached Kinote yet. It is lost when you leave this page.';

/** Whether what was typed would be gone with the page: it is not on its way to the server, or the server took it no more. */
export const wouldLose = (live: { access: 'read' | 'write'; connection: ConnectionState; unsaved: boolean }): boolean =>
  live.unsaved && (live.access === 'read' || live.connection !== 'connected');

const UNREAD = /^Extraction failed$| could not be read$/;
const reasonOf = (error: string | null) => error?.match(/^Extraction failed after \d+ attempts?: (.+)$/s)?.[1];

export function fileState(
  file: Pick<FileDetails, 'badge' | 'placement' | 'sourceDeletedAt' | 'latestVersion' | 'indexedVersion' | 'reviewedByName'>,
  { reviewRequired, canEdit }: Reader
): State | null {
  const latest = file.latestVersion;
  if (file.sourceDeletedAt !== null && file.placement === 'synced') return { word: 'Removed at source', tone: 'quiet' };
  const status: VersionStatus | undefined = latest?.status;
  if (status === 'withdrawn') {
    if (!canEdit) return NOT_IN_SEARCH;
    return file.sourceDeletedAt !== null ? { ...NOT_IN_SEARCH, note: 'The source that sent this file has removed it' } : { ...NOT_IN_SEARCH, next: 'putBack' };
  }
  if (!canEdit) return reviewRequired && status === 'indexed' ? settled(true, false) : null;
  switch (status) {
    case 'failed': {
      if (!UNREAD.test(file.badge)) return FAILED;
      const why = reasonOf(latest!.error);
      return { word: 'Saved', tone: 'bad', note: `Its text can’t be searched${why ? `. ${why}` : ''}`, next: 'tryAgain' };
    }
    case 'extracting':
      return { word: 'Saved', tone: 'quiet', note: 'Its text is being read' };
    case 'pending_review':
      return waiting(file.indexedVersion !== null);
    case 'rejected':
      return { ...turnedDown(latest!.reviewNote, file.reviewedByName), tone: 'bad' };
    case 'stored':
      return latest!.mimeType.startsWith('image/') ? settled(false, false) : { word: 'Saved', tone: 'fine', note: 'There is no text in it to search' };
    default:
      return settled(reviewRequired, limitReached(file.badge));
  }
}
