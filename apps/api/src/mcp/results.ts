import { z } from 'zod';
import type { VersionRow } from '@kinote/core';
import { shortId } from './format.js';
import type { ToolContext } from './tool.js';

/** What an agent acts on about a page: one word, from its latest version's status. */
export type PageState = 'waiting_for_review' | 'indexing' | 'searchable' | 'rejected' | 'withdrawn' | 'failed' | 'stored' | 'draft';

export function pageState(status: VersionRow['status'] | null | undefined): PageState {
  switch (status) {
    case 'pending_review':
      return 'waiting_for_review';
    case 'extracting':
    case 'indexing':
      return 'indexing';
    case 'indexed':
    case 'superseded': // the latest is never superseded; mapped for completeness
      return 'searchable';
    case 'rejected':
    case 'withdrawn':
    case 'failed':
    case 'stored':
      return status;
    default:
      return 'draft';
  }
}

/** The documented sentence whenever review holds a change: `waiting for review (review <first 8 of the id>)`. */
export const reviewMarker = (reviewId: string) => `waiting for review (review ${shortId(reviewId)})`;

/**
 * What a person decides when review holds a change: the held version's id or the suggestion's id, and where the
 * Reviews page opens it. Both null when nothing is held.
 */
export function reviewRef(ctx: Pick<ToolContext, 'agent' | 'deps'>, id: string | null): { review_id: string | null; review_url: string | null } {
  if (!id) return { review_id: null, review_url: null };
  const base = ctx.deps.publicUrl?.replace(/\/+$/, '');
  return {
    review_id: id,
    review_url: base ? `${base}/w/${encodeURIComponent(ctx.agent.tenantSlug)}/reviews?review=${id}` : null,
  };
}

const STATE = z.enum(['waiting_for_review', 'indexing', 'searchable', 'rejected', 'withdrawn', 'failed', 'stored', 'draft']);
/** An error result only: the page is not at the version the call was made from, and what it says now. */
const conflict = {
  error: z.literal('version_conflict').optional(),
  current: z.object({ version: z.number().int().nullable(), title: z.string(), markdown: z.string() }).optional(),
};
const review = { review_id: z.string().nullable(), review_url: z.string().nullable() };

/** The declared `outputSchema` of each page tool (shapes in docs/agent-results.md). */
export const OUTPUT = {
  create: { page_id: z.string(), title: z.string(), space_id: z.string(), parent_id: z.string().nullable(), version: z.number().int().nullable(), state: STATE, created: z.boolean(), ...review },
  edit: {
    page_id: z.string(),
    version: z.number().int().nullable(),
    state: STATE,
    ...review,
    edits: z.array(
      z.object({
        label: z.string(),
        result: z.enum(['applied', 'suggested', 'refused']),
        detail: z.string(),
        suggestion_id: z.string().nullable(),
      })
    ),
  },
  /** What was done, or (an error result) why nothing was and the page's current text. */
  delete: {
    page_id: z.string(),
    result: z.enum(['deleted', 'requested']).optional(),
    review_id: z.string().nullable().optional(),
    review_url: z.string().nullable().optional(),
    ...conflict,
  },
  place: { page_id: z.string(), space_id: z.string(), parent_id: z.string().nullable(), version: z.number().int().nullable(), state: STATE, ...review },
  read: {
    page_id: z.string(),
    kind: z.enum(['page', 'file']),
    title: z.string(),
    space_id: z.string(),
    version: z.number().int().nullable(),
    state: STATE,
    indexed_version: z.number().int().nullable(),
    // Level "markdown" only.
    parent_id: z.string().nullable().optional(),
    markdown: z.string().optional(),
    formatting_lost: z.boolean().optional(),
    unsaved_changes: z.boolean().optional(),
  },
  /** The page as it now is, or (an error result) why nothing was written and the page's current text. */
  replacePage: {
    page_id: z.string(),
    result: z.enum(['replaced', 'unchanged']).optional(),
    title: z.string().optional(),
    version: z.number().int().nullable().optional(),
    state: STATE.optional(),
    markdown: z.string().optional(),
    review_id: z.string().nullable().optional(),
    review_url: z.string().nullable().optional(),
    ...conflict,
  },
  changes: {
    changes: z.array(
      z.object({
        type: z.enum(['listed', 'created', 'edited', 'renamed', 'moved', 'deleted', 'restored', 'state_changed']),
        kind: z.enum(['page', 'file']),
        page_id: z.string(),
        title: z.string().nullable(),
        parent_id: z.string().nullable(),
        folder: z.string().nullable(),
        version: z.number().int().nullable(),
        state: z.enum([...STATE.options, 'deleted']),
        error: z.string().nullable(),
        at: z.string(),
        by: z.enum(['this_agent', 'person', 'other']),
      })
    ),
    next_cursor: z.string(),
    has_more: z.boolean(),
  },
  /** A replace either answers the new version, or (no content sent) an upload link. */
  replace: {
    page_id: z.string(),
    version: z.number().int().optional(),
    status: z.string().optional(),
    state: STATE.optional(),
    review_id: z.string().nullable().optional(),
    review_url: z.string().nullable().optional(),
    upload_id: z.string().optional(),
    url: z.string().optional(),
    expires_at: z.string().optional(),
  },
} as const;
