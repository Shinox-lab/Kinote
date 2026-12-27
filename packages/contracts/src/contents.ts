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

/** Whether `GET /versions/:id/thumbnail` has something to give. */
export const ThumbnailStateSchema = z.enum(['ready', 'none']);

export const ContentsItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
  /** False for a page with nothing on it: a plain folder. */
  hasText: z.boolean(),
  /** Pages and files directly inside a page. */
  itemsInside: z.number().int(),
  /** A file the folder's own text shows (`page_files`). */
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
  /** Whether there is a small picture of that version; null: none yet, or not a file. */
  thumbnail: ThumbnailStateSchema.nullable(),
  isCollection: z.boolean(),
});
export type ContentsItem = z.infer<typeof ContentsItemSchema>;

/**
 * Reply of GET /api/v1/needs-place: the caller's own pages and files that are in no space yet, newest first, at most
 * 200 of `total`. `fromCapture`: what they sent to Capture that waits there for a page or folder.
 */
export const NeedsPlaceResponseSchema = z.object({
  items: z.array(ContentsItemSchema.extend({ spaceId: z.string().uuid(), /** Why Capture left it. */ reason: z.string().nullable() })),
  total: z.number().int(),
  fromCapture: z.number().int(),
});
export type NeedsPlaceResponse = z.infer<typeof NeedsPlaceResponseSchema>;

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

/** Body of POST /api/v1/contents/trash, /contents/used-on and POST /api/v1/trash/restore. */
export const ContentsIdsRequestSchema = z.object({ ids: idsSchema });

/** GET /api/v1/find: live pages and files by name, the best match first; the newest when `q` is empty. */
export const FindQuerySchema = z.object({ q: z.string().max(200).default(''), type: z.enum(['picture', 'file', 'page', 'any']).default('any') });
export const FoundSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
  spaceId: z.string().uuid(),
  /** Where it is, e.g. "Docs › Contracts": the space and the folder it is in. */
  within: z.string(),
});
export type Found = z.infer<typeof FoundSchema>;
export type FindQuery = z.input<typeof FindQuerySchema>;
export const FindResponseSchema = z.array(FoundSchema);

/** Reply of POST /api/v1/contents/used-on: `count` pages the caller can open, the first 20 by name. */
export const UsedOnResponseSchema = z.object({
  pages: z.array(z.object({ id: z.string().uuid(), title: z.string(), icon: z.string().nullable(), spaceId: z.string().uuid(), spaceName: z.string() })),
  count: z.number().int(),
  /** Whether there are also pages the caller can't open: neither which nor how many. */
  hidden: z.boolean(),
});
export type UsedOnResponse = z.infer<typeof UsedOnResponseSchema>;

export const TrashContentsResponseSchema = z.object({
  /** `itemsInside`: everything that went along, at any depth. */
  trashed: z.array(z.object({ id: z.string().uuid(), title: z.string(), itemsInside: z.number().int() })),
  failed: z.array(ContentsFailureSchema),
});
export type TrashContentsResponse = z.infer<typeof TrashContentsResponseSchema>;

export const TrashItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['page', 'file']),
  title: z.string(),
  icon: z.string().nullable(),
  spaceId: z.string().uuid(),
  spaceName: z.string(),
  /** The folder it was in; null at the top of the space, or when that is no longer known. */
  folder: z.string().nullable(),
  deletedAt: z.string().datetime(),
  deletedBy: z.string().nullable(),
  itemsInside: z.number().int(),
});
export type TrashItem = z.infer<typeof TrashItemSchema>;
/** Reply of GET /api/v1/trash?q=: the newest first; `more` when there are older ones than fit. */
export const TrashResponseSchema = z.object({ items: z.array(TrashItemSchema), more: z.boolean() });
export type TrashResponse = z.infer<typeof TrashResponseSchema>;

export const RestoreContentsResponseSchema = z.object({
  restored: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      spaceId: z.string().uuid(),
      parentId: z.string().uuid().nullable(),
      /** Where it is now: the folder's name, or the space's. */
      place: z.string(),
      /** Whether text that was in search waits for someone's approval before it is again. */
      waiting: z.boolean(),
    })
  ),
  failed: z.array(ContentsFailureSchema),
});
export type RestoreContentsResponse = z.infer<typeof RestoreContentsResponseSchema>;

export const MAX_ZIP_FILES = 500;
export const MAX_ZIP_BYTES = 1024 ** 3;
/** Reply of POST /api/v1/contents/zip: a link that works for a minute, and what the zip will hold. */
export const ZipLinkSchema = z.object({ url: z.string(), name: z.string(), files: z.number().int(), bytes: z.number().int() });
export type ZipLink = z.infer<typeof ZipLinkSchema>;
