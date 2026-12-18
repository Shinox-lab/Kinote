import type { ReviewItem, ReviewRequestItem } from '@kinote/contracts';
import { formatBytes } from './fileUi.js';
import { mimeLabel } from './mime.js';

// Pure helpers behind the review queue: the reject note rule and why Approve is off.
// Whether the actor may approve is the server's (`canApprove`); nothing is derived here.

/** The API's limit for a review note (RejectVersionRequestSchema). */
export const REJECT_NOTE_MAX = 300;

/** The note as the API sees it (trimmed): its length, and whether it is 1 to 300 characters. */
export function rejectNoteState(note: string): { length: number; valid: boolean } {
  const length = note.trim().length;
  return { length, valid: length >= 1 && length <= REJECT_NOTE_MAX };
}

/** Why Approve is disabled, in plain words; null when the server says the actor may approve. */
export function approveBlockedReason(item: Pick<ReviewItem, 'canApprove'>): string | null {
  return item.canApprove
    ? null
    : "You proposed this change — approve needs someone who didn't write it.";
}

/** "PDF · 2.4 MB" for a file item of the queue; null for a page. */
export function fileMeta(item: Pick<ReviewItem, 'file'>): string | null {
  return item.file ? `${mimeLabel(item.file.mimeType)} · ${formatBytes(item.file.sizeBytes)}` : null;
}

/** The Reviews screen's params: `?review=<version id>` (phone detail) and `?agent=<agent id>` (only that agent's items). */
export function parseReviewSearch(search: Record<string, unknown>): { review?: string; agent?: string } {
  return {
    ...(typeof search.review === 'string' && search.review !== '' ? { review: search.review } : {}),
    ...(typeof search.agent === 'string' && search.agent !== '' ? { agent: search.agent } : {}),
  };
}

/** The Reviews page's bar when `?agent=` narrows it to one agent (null name: the agent is not in the list, e.g. not yours). */
export function agentFilterText(name: string | null): string {
  return `Showing changes from ${name ?? 'one agent'}`;
}

/** A standalone request's heading: a delete request, or a change to a page. */
export function requestHeading(item: Pick<ReviewRequestItem, 'suggestion' | 'document'>): string {
  return item.suggestion.kind === 'archive' ? `Delete ‘${item.document.title}’` : `Change to ‘${item.document.title}’`;
}
