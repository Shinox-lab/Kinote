import { z } from 'zod';

/** Items one bulk call takes. */
export const MAX_CONTENTS_IDS = 200;

/**
 * What a row says when a page or file is not plainly fine: a draft not sent for review, waiting for it, still being
 * read, not in search (`failed`), text that can't be read, turned down, waiting for the plan's limit to reset, gone at
 * its source, or taken out of search by a reviewer (`hidden`).
 */
export const ContentsStateSchema = z.enum(['ok', 'draft', 'review', 'reading', 'failed', 'unreadable', 'rejected', 'paused', 'removed', 'hidden']);
export type ContentsState = z.infer<typeof ContentsStateSchema>;

export const ContentsItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
  /** False for a page with nothing on it: a plain folder. */
  hasText: z.boolean(),
  /** Pages and files directly inside a page. */
  itemsInside: z.number().int(),
  /** A file the folder's own text shows. */
  inText: z.boolean(),
  state: ContentsStateSchema,
  changedAt: z.string().datetime(),
  changedBy: z.string().nullable(),
  /** A file: the version the caller may open. Null, with its size and hash, when there is none. */
  versionId: z.string().uuid().nullable(),
  sizeBytes: z.number().int().nullable(),
  contentHash: z.string().nullable(),
  /** A partner's folder: people can't rename, move or delete it. */
  fixed: z.boolean(),
  /** A file its source keeps up to date. */
  fromSource: z.boolean(),
  isCollection: z.boolean(),
});
export type ContentsItem = z.infer<typeof ContentsItemSchema>;

/** Reply of GET /api/v1/spaces/:id/contents?parent=. */
export const ContentsResponseSchema = z.object({
  space: z.object({ id: z.string().uuid(), name: z.string(), slug: z.string(), myRole: z.enum(['viewer', 'editor', 'reviewer', 'admin']), reviewRequired: z.boolean() }),
  /** From the top of the space down to the folder itself; empty at the top. */
  path: z.array(z.object({ id: z.string().uuid(), title: z.string(), icon: z.string().nullable() })),
  items: z.array(ContentsItemSchema),
});
export type ContentsResponse = z.infer<typeof ContentsResponseSchema>;

const idsSchema = z.array(z.string().uuid()).min(1).max(MAX_CONTENTS_IDS);

/** One item a bulk call could not do, and why: `message` finishes "Services could not be moved: …". */
export const ContentsFailureSchema = z.object({ id: z.string().uuid(), title: z.string(), error: z.string(), message: z.string() });
export type ContentsFailure = z.infer<typeof ContentsFailureSchema>;

export const MoveContentsRequestSchema = z.object({
  ids: idsSchema,
  target_space_id: z.string().uuid(),
  target_parent_id: z.string().uuid().nullable().default(null),
});
export const MoveContentsResponseSchema = z.object({
  /** `canUndo` is false when moving back would not leave the item as it was. */
  moved: z.array(z.object({ id: z.string().uuid(), title: z.string(), fromSpaceId: z.string().uuid(), fromParentId: z.string().uuid().nullable(), canUndo: z.boolean() })),
  failed: z.array(ContentsFailureSchema),
});
export type MoveContentsResponse = z.infer<typeof MoveContentsResponseSchema>;

export const CreateFolderRequestSchema = z.object({
  space_id: z.string().uuid(),
  parent_id: z.string().uuid().nullable().default(null),
  name: z.string().trim().min(1).max(200),
  /** The caller's own name for it: asked for twice, it is made once. */
  client_ref: z.string().min(1).max(200).optional(),
});
