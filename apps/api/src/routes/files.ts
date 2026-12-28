import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import {
  withTenantTx,
  documents,
  spaces,
  versions,
  chunks,
  writeAuditEvent,
  lockDocument,
  type DbTransaction,
  type DocumentRow,
  violatesUnique,
} from '@kinote/db';
import {
  AppError,
  MoveFileRequestSchema,
  UpdateTitleRequestSchema,
  UploadFileFieldsSchema,
  type ChunkInspector,
  type DocumentSummary,
  type FileDetails,
  type FileVersion,
  type FileVersionList,
  type UploadFileResponse,
  type VersionText,
  RestoreVersionParamsSchema,
} from '@kinote/contracts';
import {
  requireSpaceRole,
  requireDocumentRole,
  assertValidUuid,
  cleanFileName,
  detectAnyFile,
  detectFileTypeOf,
  isTenantAdmin,
  fileObjectPath,
  THUMBNAIL_SIZES,
  thumbnailName,
  insertFileVersion,
  loadFileChunks,
  type Actor,
  type DetectedFile,
  type VersionRow,
  relocateDocument,
  currentFileVersion,
  leaveRestInTrash,
  OUT_OF_TRASH,
  putInTrash,
  withdrawLiveVersions,
  type SpaceAccess,
} from '@kinote/core';
import { signMediaToken, verifyMediaToken, type ObjectStorage } from '@kinote/shared';
import { actorForUser } from '../auth/actor.js';
import {
  requeueWithdrawnFile,
  requireVisibleParent,
  versionToRestore,
  wouldCreateCycle,
} from '../documents/lifecycle.js';
import { computeFileBadge } from '../pages/badge.js';
import { indexingPausedIn } from '../usageLimits.js';
import { resolveActorNames } from '../people.js';
import { reviewerName, toDocumentSummary, toVersionSummary } from './pages.js';

/** What the file routes need besides the database. */
export interface FileDeps {
  storage: ObjectStorage;
  /** Where files wait on disk; unset: the OS temp dir. */
  tmpDir?: string;
  /** Test seam: runs after the bytes were stored and before the database transaction. */
  afterStore?: () => Promise<void>;
}

import { spoolUpload, type UploadedFile } from '../uploadedFile.js';
export type { UploadedFile };

export interface UploadOutcome {
  /** `unchanged`: the same bytes were already there, nothing was written. */
  status: 'created' | 'unchanged';
  response: UploadFileResponse;
}

/** A version row as the published FileVersion: the 12 summary keys plus the file facts. */
export function toFileVersion(row: VersionRow): FileVersion {
  return {
    ...toVersionSummary(row),
    fileName: row.fileName ?? row.title,
    mimeType: row.mimeType ?? 'application/octet-stream',
    sizeBytes: row.sizeBytes ?? 0,
    // Searchable text: text was read, and it was not set aside as `stored` (a blank scan keeps an empty extract).
    hasText: row.extractedKey !== null && row.status !== 'stored',
    thumbnail: row.thumbnail,
  };
}

/** With `any` (a person's own upload), a type Kinote does not know is kept for download instead of refused. */
export function detect(file: UploadedFile, opts: { any?: boolean } = {}): DetectedFile {
  const result = (opts.any ? detectAnyFile : detectFileTypeOf)(file.name, { sizeBytes: file.sizeBytes, head: file.head, zipEntries: () => file.zipEntries() });
  if (!result.ok) {
    throw new AppError(result.reason === 'empty' ? 'empty_file' : 'unsupported_file_type');
  }
  return result.file;
}

function unchanged(doc: DocumentRow, ver: VersionRow): UploadOutcome {
  return {
    status: 'unchanged',
    response: { document: toDocumentSummary(doc), version: toFileVersion(ver), unchanged: true },
  };
}

type SpaceRow = typeof spaces.$inferSelect;

/** The space an upload lands in: the one named, or the tenant's Inbox. Editor or higher in it. */
async function targetSpace(
  tx: DbTransaction,
  actor: Actor,
  spaceId: string | undefined,
  lock?: 'share'
): Promise<SpaceRow> {
  let id = spaceId;
  if (!id) {
    const [inbox] = await tx
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.tenantId, actor.tenantId), eq(spaces.kind, 'inbox')));
    if (!inbox) throw new AppError('space_not_found');
    id = inbox.id;
  }
  const { space } = await requireSpaceRole(tx, actor, id, 'editor', lock ? { lock } : {});
  return space;
}

/**
 * A live file in `space` whose latest version has these bytes and is not
 * withdrawn; with `at`, only one of that name (ignoring case) in that folder. In the Inbox only the actor's own files count: another member's
 * file must look exactly like no file at all.
 */
async function findDuplicate(
  tx: DbTransaction,
  actor: Actor,
  space: Pick<SpaceRow, 'id' | 'kind'>,
  contentHash: string,
  at?: { parentId: string | null; name: string }
): Promise<{ doc: DocumentRow; ver: VersionRow } | null> {
  const [found] = await tx
    .select({ doc: documents, ver: versions })
    .from(documents)
    .innerJoin(
      versions,
      and(eq(versions.tenantId, documents.tenantId), eq(versions.id, documents.latestVersionId))
    )
    .where(
      and(
        eq(documents.tenantId, actor.tenantId),
        eq(documents.spaceId, space.id),
        eq(documents.kind, 'file'),
        isNull(documents.archivedAt),
        isNull(documents.sourceDeletedAt),
        eq(versions.tenantId, actor.tenantId),
        eq(versions.contentHash, contentHash),
        ne(versions.status, 'withdrawn'),
        at
          ? and(
              at.parentId ? eq(documents.parentId, at.parentId) : isNull(documents.parentId),
              sql`lower(${documents.title}) = lower(${at.name})`
            )
          : undefined,
        space.kind === 'inbox'
          ? and(
              eq(documents.createdByType, actor.principalType),
              eq(documents.createdBy, actor.principalId)
            )
          : undefined
      )
    )
    .limit(1);
  return found ?? null;
}

/** Stores the original bytes; on any failure after this the bytes are deleted again (best effort). */
export async function withStoredBytes<T>(
  deps: FileDeps,
  tenantId: string,
  documentId: string,
  versionId: string,
  file: UploadedFile,
  detected: DetectedFile,
  run: (objectKey: string) => Promise<{ result: T; keep: boolean }>
): Promise<T> {
  const { objectKey } = await deps.storage.put(
    tenantId,
    fileObjectPath(documentId, versionId, 'original'),
    file.open(),
    detected.mimeType
  );
  try {
    await deps.afterStore?.();
    const { result, keep } = await run(objectKey);
    if (!keep) await deps.storage.delete(tenantId, objectKey).catch(() => undefined);
    return result;
  } catch (err) {
    await deps.storage.delete(tenantId, objectKey).catch(() => undefined);
    throw err;
  }
}

/**
 * Uploads a new file (editor or higher in the target space; Inbox when none is
 * named). Order: permission and duplicate check first, so a refused upload
 * stores nothing; then the bytes; then, in one transaction under a lock on
 * (space, bytes), the duplicate check again, the document, its first version
 * and the `file.extract` job. The same bytes already in the space (in the
 * Inbox: among the actor's own files) answer `unchanged`, unless the client
 * asked for a copy (an explicit paste onto a tree row).
 *
 * `person`: someone put it there themselves, in the console. Any type is kept, and only the same name and bytes in the
 * same folder is already there: elsewhere in the space the file is stored where it was put.
 */
export async function uploadFile(
  actor: Actor,
  input: { fields: unknown; file: UploadedFile },
  deps: FileDeps,
  opts: { person?: boolean } = {}
): Promise<UploadOutcome> {
  const fields = UploadFileFieldsSchema.parse(input.fields);
  const copy = fields.copy === 'true';
  const detected = detect(input.file, { any: opts.person === true });
  const name = cleanFileName(input.file.name);
  const { contentHash } = input.file;
  const clientRef = fields.client_ref ?? null;
  const at = opts.person ? { parentId: fields.parent_id ?? null, name } : undefined;
  const earlier = clientRef ? await uploadedEarlier(actor, clientRef) : null;
  if (earlier) return earlier;

  const gate = await withTenantTx(actor.tenantId, async (tx) => {
    const space = await targetSpace(tx, actor, fields.space_id);
    if (fields.parent_id) await requireVisibleParent(tx, actor, fields.parent_id, space.id);
    return { space, duplicate: copy ? null : await findDuplicate(tx, actor, space, contentHash, at) };
  });
  if (gate.duplicate) return unchanged(gate.duplicate.doc, gate.duplicate.ver);

  const documentId = randomUUID();
  const versionId = randomUUID();
  return withStoredBytes(deps, actor.tenantId, documentId, versionId, input.file, detected, (objectKey) =>
    withTenantTx(actor.tenantId, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.tenantId}:${gate.space.id}:${contentHash}`}, 0))`
      );
      const space = await targetSpace(tx, actor, gate.space.id, 'share');
      if (fields.parent_id) await requireVisibleParent(tx, actor, fields.parent_id, space.id);

      const duplicate = copy ? null : await findDuplicate(tx, actor, space, contentHash, at);
      if (duplicate) return { result: unchanged(duplicate.doc, duplicate.ver), keep: false };

      const [doc] = await tx
        .insert(documents)
        .values({
          id: documentId,
          tenantId: actor.tenantId,
          spaceId: space.id,
          parentId: fields.parent_id ?? null,
          kind: 'file',
          title: name,
          placement: 'pinned',
          clientRef,
          createdByType: actor.principalType,
          createdBy: actor.principalId,
        })
        .returning();
      const version = await insertFileVersion(tx, {
        tenantId: actor.tenantId,
        doc: doc!,
        versionId,
        file: {
          name,
          mimeType: detected.mimeType,
          sizeBytes: input.file.sizeBytes,
          contentHash,
          objectKey,
          handling: detected.handling,
        },
        actor: { type: actor.principalType, id: actor.principalId },
        reason: 'upload',
      });
      await writeAuditEvent(tx, {
        tenantId: actor.tenantId,
        type: 'file.uploaded',
        actorType: actor.principalType,
        actorId: actor.principalId,
        subjectType: 'file',
        subjectId: doc!.id,
        payload: { spaceId: space.id, fileName: name, sizeBytes: input.file.sizeBytes },
      });
      return {
        result: {
          status: 'created' as const,
          response: { document: toDocumentSummary(doc!), version: toFileVersion(version), unchanged: false },
        },
        keep: true,
      };
    })
  ).catch(async (err) => {
    // The same upload came twice at once, and the other one made the file.
    const made = clientRef && violatesUnique(err, 'documents_client_ref_idx') ? await uploadedEarlier(actor, clientRef) : null;
    if (made) return made;
    throw err;
  });
}

/** The file an earlier try of this upload made, wherever it is now; null when none did. */
async function uploadedEarlier(actor: Actor, clientRef: string): Promise<UploadOutcome | null> {
  return withTenantTx(actor.tenantId, async (tx) => {
    const [made] = await tx
      .select({ doc: documents, ver: versions })
      .from(documents)
      .innerJoin(versions, and(eq(versions.tenantId, documents.tenantId), eq(versions.id, documents.latestVersionId)))
      .where(
        and(
          eq(documents.tenantId, actor.tenantId),
          eq(documents.createdByType, actor.principalType),
          eq(documents.createdBy, actor.principalId),
          eq(documents.clientRef, clientRef),
          eq(documents.kind, 'file')
        )
      );
    if (!made) return null;
    await requireDocumentRole(tx, actor, made.doc, 'viewer', { notFound: 'document_not_found' });
    return { status: 'unchanged', response: { document: toDocumentSummary(made.doc), version: toFileVersion(made.ver), unchanged: false } };
  });
}

/**
 * The file a person may add a version to, with its latest version. Access
 * first (a file the actor cannot see is 404 `document_not_found`, a role below
 * editor 403); then the state: archived is 409 `page_archived` (worded for a
 * file), a synced file is 409 `managed_by_source`.
 */
async function loadReplaceable(
  tx: DbTransaction,
  actor: Actor,
  fileId: string,
  lock: boolean
): Promise<{ doc: DocumentRow; latest: VersionRow | null }> {
  const doc = lock
    ? await lockDocument(tx, actor.tenantId, fileId)
    : (
        await tx
          .select()
          .from(documents)
          .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, fileId)))
      )[0];
  if (!doc || doc.kind !== 'file') throw new AppError('document_not_found');
  await requireDocumentRole(tx, actor, doc, 'editor', { notFound: 'document_not_found' });
  if (doc.archivedAt) {
    throw new AppError('page_archived', 'This file is archived. Restore it before making changes.');
  }
  if (doc.placement === 'synced') throw new AppError('managed_by_source');
  const [latest = null] = doc.latestVersionId
    ? await tx
        .select()
        .from(versions)
        .where(and(eq(versions.tenantId, actor.tenantId), eq(versions.id, doc.latestVersionId)))
    : [];
  return { doc, latest };
}

const sameAsLatest = (latest: VersionRow | null, hash: string) =>
  latest !== null && latest.contentHash === hash && latest.status !== 'withdrawn';

/** What an agent whose copy came from `base` is told when the file's current version is another one. */
export async function baseConflictMessage(tx: DbTransaction, tenantId: string, current: VersionRow | null, base: number): Promise<string> {
  if (!current) return 'This file has no current version. Ask a person to replace it in Kinote.';
  const names = await resolveActorNames(tx, tenantId, [{ type: current.createdByType, id: current.createdBy }]);
  const name = names.get(`${current.createdByType}:${current.createdBy}`) ?? 'someone';
  const by = current.createdByType === 'agent' ? `Agent "${name}"` : name;
  const at = current.createdAt.toISOString().slice(0, 16).replace('T', ' ');
  return `This file changed since v${base}: v${current.number} by ${by} at ${at}. Download it again, redo your change on v${current.number}, and send base_version ${current.number}.`;
}

/**
 * Adds a version to an existing file (editor or higher). The same bytes as the
 * latest version, unless it was withdrawn, answer `unchanged`.
 *
 * With `baseVersion` (an agent's replace): "the same bytes" means the file's current version (the newest that
 * is not rejected, withdrawn or failed), checked before the base so a retry answers `unchanged`; then a base
 * other than the current version's number is 409 `version_conflict`, naming who made the current version and
 * when. Both are checked again under the document lock, so of two replaces on one base only one is added.
 */
export async function replaceFile(
  actor: Actor,
  fileId: string,
  file: UploadedFile,
  deps: FileDeps,
  opts: { baseVersion?: number; person?: boolean; reason?: 'upload' | 'restore' } = {}
): Promise<UploadOutcome> {
  assertValidUuid(fileId, 'document_not_found');
  const detected = detect(file, { any: opts.person === true });
  const name = cleanFileName(file.name);
  const { contentHash } = file;
  const guarded = opts.baseVersion !== undefined;

  /** The guard of an agent's replace: unchanged, a conflict, or go on. */
  const check = async (tx: DbTransaction, doc: DocumentRow, latest: VersionRow | null): Promise<UploadOutcome | null> => {
    if (!guarded) return latest && sameAsLatest(latest, contentHash) ? unchanged(doc, latest) : null;
    const current = await currentFileVersion(tx, actor.tenantId, doc.id);
    if (current && current.contentHash === contentHash) return unchanged(doc, current);
    if ((current?.number ?? 0) !== opts.baseVersion) throw new AppError('version_conflict', await baseConflictMessage(tx, actor.tenantId, current, opts.baseVersion!));
    return null;
  };

  const early = await withTenantTx(actor.tenantId, async (tx) => {
    const gate = await loadReplaceable(tx, actor, fileId, false);
    return check(tx, gate.doc, gate.latest);
  });
  if (early) return early;

  const versionId = randomUUID();
  return withStoredBytes(deps, actor.tenantId, fileId, versionId, file, detected, (objectKey) =>
    withTenantTx(actor.tenantId, async (tx) => {
      const { doc, latest } = await loadReplaceable(tx, actor, fileId, true);
      const settled = await check(tx, doc, latest);
      if (settled) return { result: settled, keep: false };
      if (doc.sourceDeletedAt) {
        // A pinned file whose source removed it: the person's replacement takes it over, so the removal
        // mark goes (a worker settles every version of a removed file as withdrawn). The source can
        // still bring it back with a PUT.
        await tx
          .update(documents)
          .set({ sourceDeletedAt: null })
          .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, fileId)));
      }
      const version = await insertFileVersion(tx, {
        tenantId: actor.tenantId,
        doc,
        versionId,
        file: {
          name,
          mimeType: detected.mimeType,
          sizeBytes: file.sizeBytes,
          contentHash,
          objectKey,
          handling: detected.handling,
        },
        actor: { type: actor.principalType, id: actor.principalId },
        reason: opts.reason ?? 'upload',
      });
      return {
        result: {
          status: 'created' as const,
          response: { document: toDocumentSummary(doc), version: toFileVersion(version), unchanged: false },
        },
        keep: true,
      };
    })
  );
}

/**
 * POST /api/v1/files/:id/versions/:n/restore: adds version `n`'s bytes again as the file's newest version (editor), under
 * the space's review rule. It is a copy of its own, named as the file is now.
 */
export async function restoreFileVersion(actor: Actor, fileId: string, n: unknown, deps: FileDeps): Promise<UploadOutcome> {
  assertValidUuid(fileId, 'document_not_found');
  const { doc, ver } = await withTenantTx(actor.tenantId, async (tx) => {
    const { doc } = await loadReplaceable(tx, actor, fileId, false);
    const number = RestoreVersionParamsSchema.safeParse({ n });
    const [ver] = number.success
      ? await tx.select().from(versions).where(and(eq(versions.tenantId, actor.tenantId), eq(versions.documentId, fileId), eq(versions.number, number.data.n)))
      : [];
    if (!ver?.objectKey) throw new AppError('version_not_found');
    return { doc, ver };
  });
  const { stream, sizeBytes } = await deps.storage.getStream(actor.tenantId, ver.objectKey!);
  const file = await spoolUpload(nameNow(doc, ver), stream, deps.tmpDir);
  try {
    if (file.sizeBytes !== sizeBytes) throw new AppError('file_unreadable');
    return await replaceFile(actor, fileId, file, deps, { person: true, reason: 'restore' });
  } finally {
    await file.dispose();
  }
}

/** What a version's file is called: the name the file has now, unless that is of another type (`menu.docx`, then `menu.pdf`). */
export function nameNow(doc: Pick<DocumentRow, 'title'>, ver: Pick<VersionRow, 'fileName' | 'title'>): string {
  const was = ver.fileName ?? ver.title;
  return extname(doc.title).toLowerCase() === extname(was).toLowerCase() ? doc.title : was;
}

/**
 * Reads a multipart upload: exactly one file part and optional text fields
 * (an empty text field counts as absent, as browsers send them). The file is
 * written to a temporary file as it arrives (see spoolUpload), and the caller
 * disposes of it. A file over the server limit is 413 `file_too_large`; a
 * request that is not multipart, has no file or has more than one is 400
 * `validation_failed`.
 */
export async function readMultipartUpload(
  req: FastifyRequest,
  tmpDir?: string
): Promise<{ fields: Record<string, string>; file: UploadedFile }> {
  if (!req.isMultipart()) throw new AppError('validation_failed');
  const fields: Record<string, string> = {};
  let file: UploadedFile | null = null;
  try {
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (file) throw new AppError('validation_failed');
        file = await spoolUpload(part.filename, part.file, tmpDir);
        // Past the size limit the stream just ends early, marked truncated.
        if (part.file.truncated) throw new AppError('file_too_large');
      } else if (typeof part.value === 'string' && part.value !== '') {
        fields[part.fieldname] = part.value;
      }
    }
  } catch (err) {
    await file?.dispose();
    if (err instanceof AppError) throw err;
    const code = (err as { code?: unknown }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError('file_too_large');
    if (typeof code === 'string' && code.startsWith('FST_')) throw new AppError('validation_failed');
    throw err;
  }
  if (!file) throw new AppError('validation_failed');
  return { fields, file };
}

/** Reads a multipart upload, runs `run` with it, and removes its temporary file whatever happens. */
export async function withMultipartUpload<T>(
  req: FastifyRequest,
  tmpDir: string | undefined,
  run: (upload: { fields: Record<string, string>; file: UploadedFile }) => Promise<T>
): Promise<T> {
  const upload = await readMultipartUpload(req, tmpDir);
  try {
    return await run(upload);
  } finally {
    await upload.file.dispose();
  }
}

export const fileArchived = () =>
  new AppError('page_archived', 'This file is archived. Restore it before making changes.');

/**
 * Locks a file's document row (the first statement of every writer that
 * changes what a file publishes). Unknown, other-tenant and non-file
 * documents answer 404 `document_not_found`.
 */
async function lockFile(tx: DbTransaction, tenantId: string, fileId: string): Promise<DocumentRow> {
  const doc = await lockDocument(tx, tenantId, fileId);
  if (doc.kind !== 'file') throw new AppError('document_not_found');
  return doc;
}

/**
 * Renames a file (editor): the name the tree and the file screen show. The
 * stored file keeps its own name, so a download is still the file that was
 * uploaded. A file a source keeps in sync is not renamed by hand (409
 * `managed_by_source`), and an archived file is not renamed at all (409
 * `page_archived`).
 */
export async function renameFile(actor: Actor, fileId: string, input: unknown): Promise<DocumentSummary> {
  assertValidUuid(fileId, 'document_not_found');
  const parsed = UpdateTitleRequestSchema.parse(input);

  return withTenantTx(actor.tenantId, async (tx) => {
    const doc = await lockFile(tx, actor.tenantId, fileId);
    await requireDocumentRole(tx, actor, doc, 'editor', { notFound: 'document_not_found' });
    if (doc.archivedAt) throw fileArchived();
    if (doc.placement === 'synced') throw new AppError('managed_by_source');
    const [updated] = await tx
      .update(documents)
      .set({ title: parsed.title })
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, fileId)))
      .returning();
    // A version still on its way into search would bring the old name back with it.
    if (doc.latestVersionId) {
      await tx
        .update(versions)
        .set({ title: parsed.title })
        .where(and(eq(versions.tenantId, actor.tenantId), eq(versions.id, doc.latestVersionId)));
    }
    await writeAuditEvent(tx, {
      tenantId: actor.tenantId,
      type: 'file.renamed',
      actorType: actor.principalType,
      actorId: actor.principalId,
      subjectType: 'file',
      subjectId: fileId,
      payload: { previousTitle: doc.title, title: parsed.title },
    });
    return toDocumentSummary(updated!);
  });
}

/**
 * Moves a file (editor on both the source and the target space) the way
 * `movePage` moves a page, without slugs. A move pins the file. A cross-space
 * move into a review space by someone who does not review there sends the
 * indexed version back to review; any other cross-space move updates
 * `chunks.space_id` and `chunks.inbox_owner` in place. The target parent must
 * be a live page of the target space the actor can see (404 `parent_not_found`);
 * only the creator or a tenant admin may move a file into the Inbox.
 */
export async function moveFile(actor: Actor, fileId: string, input: unknown): Promise<DocumentSummary> {
  assertValidUuid(fileId, 'document_not_found');
  const parsed = MoveFileRequestSchema.parse(input);

  return withTenantTx(actor.tenantId, async (tx) => {
    const doc = await lockFile(tx, actor.tenantId, fileId);
    await requireDocumentRole(tx, actor, doc, 'editor', { notFound: 'document_not_found' });
    if (doc.archivedAt) throw fileArchived();
    const { space: targetSpace, effectiveRole: targetRole } = await requireSpaceRole(
      tx,
      actor,
      parsed.target_space_id,
      'editor',
      { lock: 'share' }
    );
    if (
      targetSpace.kind === 'inbox' &&
      !isTenantAdmin(actor) &&
      !(doc.createdByType === actor.principalType && doc.createdBy === actor.principalId)
    ) {
      throw new AppError('forbidden', 'Only the creator of a file can move it into the Inbox.');
    }
    if (parsed.target_parent_id) {
      await requireVisibleParent(tx, actor, parsed.target_parent_id, parsed.target_space_id);
      if (await wouldCreateCycle(tx, actor.tenantId, fileId, parsed.target_parent_id)) {
        throw new AppError('parent_cycle');
      }
    }

    const updated = await relocateDocument(tx, actor.tenantId, doc, {
      spaceId: parsed.target_space_id,
      spaceKind: targetSpace.kind,
      reviewRequired: targetSpace.reviewRequired,
      moverReviews: targetRole === 'reviewer' || targetRole === 'admin',
      parentId: parsed.target_parent_id,
      position: parsed.position,
    });

    await writeAuditEvent(tx, {
      tenantId: actor.tenantId,
      type: 'file.moved',
      actorType: actor.principalType,
      actorId: actor.principalId,
      subjectType: 'file',
      subjectId: fileId,
      payload: {
        fromSpaceId: doc.spaceId,
        toSpaceId: parsed.target_space_id,
        parentId: parsed.target_parent_id,
      },
    });
    return toDocumentSummary(updated);
  });
}

/**
 * Takes a file out of the index (reviewer; no approval needed): every extracting,
 * indexed, indexing, failed or waiting version becomes `withdrawn`, the chunks
 * are deleted and `indexed_version_id` cleared, in one transaction under the
 * document lock, so search stops returning it at once.
 */
export async function withdrawFile(actor: Actor, fileId: string): Promise<DocumentSummary> {
  assertValidUuid(fileId, 'document_not_found');
  return withTenantTx(actor.tenantId, async (tx) => {
    const doc = await lockFile(tx, actor.tenantId, fileId);
    await requireDocumentRole(tx, actor, doc, 'reviewer', { notFound: 'document_not_found' });
    await withdrawLiveVersions(tx, actor.tenantId, fileId);
    const [updated] = await tx
      .update(documents)
      .set({ indexedVersionId: null, publishedVersionId: null })
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, fileId)))
      .returning();
    await writeAuditEvent(tx, {
      tenantId: actor.tenantId,
      type: 'file.withdrawn',
      actorType: actor.principalType,
      actorId: actor.principalId,
      subjectType: 'file',
      subjectId: fileId,
    });
    return toDocumentSummary(updated!);
  });
}

/** Archives a file (editor or above): withdrawn from the index, chunks deleted, `archived_at` set. */
export async function archiveFile(actor: Actor, fileId: string): Promise<DocumentSummary> {
  assertValidUuid(fileId, 'document_not_found');
  return withTenantTx(actor.tenantId, async (tx) => {
    const doc = await lockFile(tx, actor.tenantId, fileId);
    await requireDocumentRole(tx, actor, doc, 'editor', { notFound: 'document_not_found' });
    const [liveChild] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, actor.tenantId),
          eq(documents.parentId, fileId),
          isNull(documents.archivedAt)
        )
      )
      .limit(1);
    if (liveChild) throw new AppError('has_children', 'Cannot archive a file while active child documents exist.');
    return toDocumentSummary(await putInTrash(tx, actor, doc, fileId));
  });
}

/**
 * Dismisses "Removed at source" (editor): archives a synced file its source removed. A pinned
 * file that lost its source stays withdrawn and listed (a space admin archives it like any
 * file), and any file that was not removed at its source, or is already archived, is 409
 * `not_removed`.
 */
export async function dismissRemoval(actor: Actor, fileId: string): Promise<DocumentSummary> {
  assertValidUuid(fileId, 'document_not_found');
  return withTenantTx(actor.tenantId, async (tx) => {
    const doc = await lockFile(tx, actor.tenantId, fileId);
    await requireDocumentRole(tx, actor, doc, 'editor', { notFound: 'document_not_found' });
    if (doc.placement !== 'synced' || doc.sourceDeletedAt === null || doc.archivedAt !== null) {
      throw new AppError('not_removed');
    }
    return toDocumentSummary(await putInTrash(tx, actor, doc, fileId, { reason: 'removal_dismissed' }));
  });
}

/**
 * Restores an archived file: a space admin, or in the Inbox its creator. The
 * file goes back towards search under the space's review rule (`requeueWithdrawnFile`),
 * unless a reviewer had withdrawn it or its source removed it: then it stays
 * `withdrawn`. A parent that is archived or no longer a
 * page of the same space is dropped: the file returns at the top of the space.
 */
export async function restoreFile(actor: Actor, fileId: string): Promise<DocumentSummary> {
  assertValidUuid(fileId, 'document_not_found');
  return withTenantTx(actor.tenantId, async (tx) => {
    const doc = await lockFile(tx, actor.tenantId, fileId);
    const access = await requireDocumentRole(tx, actor, doc, 'viewer', {
      notFound: 'document_not_found',
      lock: 'share',
    });
    if (access.space.archivedAt) {
      throw new AppError('space_archived', 'Space is archived.');
    }
    // Editor or above; in the Inbox `requireDocumentRole` already limited the actor to the creator.
    if (access.effectiveRole === 'viewer') {
      throw new AppError('forbidden', 'You do not have permission to perform this action.');
    }
    if (!doc.archivedAt) return toDocumentSummary(doc);

    let parentId = doc.parentId;
    if (parentId) {
      const [parent] = await tx
        .select({ spaceId: documents.spaceId, kind: documents.kind, archivedAt: documents.archivedAt })
        .from(documents)
        .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, parentId)));
      if (!parent || parent.archivedAt !== null || parent.kind !== 'page' || parent.spaceId !== doc.spaceId) {
        parentId = null;
      }
    }
    const [updated] = await tx
      .update(documents)
      .set({ ...OUT_OF_TRASH, parentId })
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, fileId)))
      .returning();
    const back = doc.sourceDeletedAt === null ? await versionToRestore(tx, updated!) : null;
    if (back) await requeueWithdrawnFile(tx, updated!, back);
    await leaveRestInTrash(tx, doc);
    await writeAuditEvent(tx, {
      tenantId: actor.tenantId,
      type: 'file.restored',
      actorType: actor.principalType,
      actorId: actor.principalId,
      subjectType: 'file',
      subjectId: fileId,
      payload: { parentId },
    });
    return toDocumentSummary(updated!);
  });
}

/** The file document, readable by the actor (404 `document_not_found` otherwise, a page included). */
async function readableFile(tx: DbTransaction, actor: Actor, fileId: string): Promise<{ doc: DocumentRow; access: SpaceAccess }> {
  assertValidUuid(fileId, 'document_not_found');
  const [doc] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, fileId)));
  if (!doc || doc.kind !== 'file') throw new AppError('document_not_found');
  return { doc, access: await requireDocumentRole(tx, actor, doc, 'viewer', { notFound: 'document_not_found' }) };
}

const fileVersionsOf = (tx: DbTransaction, tenantId: string, fileId: string) =>
  tx
    .select()
    .from(versions)
    .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, fileId)))
    .orderBy(desc(versions.number));

/** GET /api/v1/files/:id: the file, its server-computed badge and its latest and indexed versions (viewer). */
export async function getFileDetails(actor: Actor, fileId: string): Promise<FileDetails> {
  return withTenantTx(actor.tenantId, async (tx) => {
    const { doc, access } = await readableFile(tx, actor, fileId);
    const all = await fileVersionsOf(tx, actor.tenantId, fileId);
    const latest = all[0] ?? null;
    const indexed = doc.indexedVersionId ? (all.find((v) => v.id === doc.indexedVersionId) ?? null) : null;
    const published = doc.publishedVersionId ? (all.find((v) => v.id === doc.publishedVersionId) ?? null) : null;
    return {
      id: doc.id,
      spaceId: doc.spaceId,
      parentId: doc.parentId,
      title: doc.title,
      archivedAt: doc.archivedAt?.toISOString() ?? null,
      placement: doc.placement,
      sourceDeletedAt: doc.sourceDeletedAt?.toISOString() ?? null,
      badge: computeFileBadge({
        latestVersion: latest
          ? { number: latest.number, status: latest.status, hasText: latest.extractedKey !== null }
          : null,
        indexedVersion: indexed ? { number: indexed.number } : null,
        sourceDeleted: doc.sourceDeletedAt !== null,
        placement: doc.placement,
        indexingPaused: latest?.status === 'indexing' && (await indexingPausedIn(tx, actor.tenantId)),
      }),
      latestVersion: latest ? toFileVersion(latest) : null,
      reviewedByName: await reviewerName(tx, actor, access, latest),
      indexedVersion: indexed ? toFileVersion(indexed) : null,
      publishedVersion: published ? toFileVersion(published) : null,
    };
  });
}

/** GET /api/v1/files/:id/versions: every version, newest first, with who made it (viewer). A script shows as "System". */
export async function listFileVersions(actor: Actor, fileId: string): Promise<FileVersionList> {
  return withTenantTx(actor.tenantId, async (tx) => {
    await readableFile(tx, actor, fileId);
    const all = await fileVersionsOf(tx, actor.tenantId, fileId);
    const names = await resolveActorNames(
      tx,
      actor.tenantId,
      all.map((v) => ({ type: v.createdByType, id: v.createdBy }))
    );
    return all.map((v) => ({
      ...toFileVersion(v),
      createdByName: names.get(`${v.createdByType}:${v.createdBy}`)!,
    }));
  });
}

/**
 * A file version and its document, readable by the actor. A version that is
 * unknown, of a page, or of a hidden file is the same 404 `version_not_found`.
 */
export async function readableFileVersion(
  tx: DbTransaction,
  actor: Actor,
  versionId: string,
  minimumRole: 'viewer' | 'editor'
): Promise<{ ver: VersionRow; doc: DocumentRow }> {
  assertValidUuid(versionId, 'version_not_found');
  const [ver] = await tx
    .select()
    .from(versions)
    .where(and(eq(versions.tenantId, actor.tenantId), eq(versions.id, versionId)));
  if (!ver) throw new AppError('version_not_found');
  const [doc] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, ver.documentId)));
  if (!doc || doc.kind !== 'file' || ver.objectKey === null) throw new AppError('version_not_found');
  const access = await requireDocumentRole(tx, actor, doc, minimumRole, { notFound: 'version_not_found' });
  // Below editor, only what has been published is readable: another version (waiting, rejected,
  // withdrawn, older, newer) is indistinguishable from one that does not exist.
  if (access.effectiveRole === 'viewer' && doc.publishedVersionId !== ver.id) {
    throw new AppError('version_not_found');
  }
  return { ver, doc };
}

const INLINE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** RFC 5987 value: everything outside the attribute characters is percent-encoded. */
export const encodeHeaderName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * GET /api/v1/versions/:id/file (viewer): the original bytes with headers that
 * can never make a browser run them. The Content-Type is the one the server
 * decided at upload (text types go out as plain text), `nosniff`, a sandbox
 * Content-Security-Policy and `no-store`; it is a download unless `inline` is
 * asked for and the file is an image.
 */
export async function downloadVersionFile(
  actor: Actor,
  versionId: string,
  opts: { inline: boolean },
  deps: Pick<FileDeps, 'storage'>
): Promise<{ stream: Readable; headers: Record<string, string> }> {
  const { ver, doc } = await withTenantTx(actor.tenantId, (tx) => readableFileVersion(tx, actor, versionId, 'viewer'));
  const mime = ver.mimeType ?? 'application/octet-stream';
  // Streamed from storage, never held whole: many parallel downloads of a large file must not fill the api's memory.
  const { stream, sizeBytes } = await deps.storage.getStream(actor.tenantId, ver.objectKey!);
  const inline = opts.inline && INLINE_MIME.has(mime);
  return {
    stream,
    headers: {
      ...(sizeBytes > 0 ? { 'content-length': String(sizeBytes) } : {}),
      'content-type': mime.startsWith('text/') ? 'text/plain; charset=utf-8' : mime,
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox',
      'cache-control': 'no-store',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeHeaderName(nameNow(doc, ver))}`,
    },
  };
}

/** GET /api/v1/versions/:id/thumbnail?size= (viewer): a small WebP picture of the version, under the version's own rule. */
export async function versionThumbnail(actor: Actor, versionId: string, size: unknown, deps: Pick<FileDeps, 'storage'>): Promise<{ stream: Readable; headers: Record<string, string> }> {
  const wanted = THUMBNAIL_SIZES.find((s) => String(s) === size);
  if (!wanted) throw new AppError('validation_failed');
  const { ver } = await withTenantTx(actor.tenantId, (tx) => readableFileVersion(tx, actor, versionId, 'viewer'));
  if (ver.thumbnail !== 'ready') throw new AppError('version_not_found');
  const { stream } = await deps.storage.getStream(actor.tenantId, `${actor.tenantId}/${fileObjectPath(ver.documentId, ver.id, thumbnailName(wanted))}`);
  return {
    stream,
    headers: { 'content-type': 'image/webp', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox', 'cache-control': 'no-store' },
  };
}

const isPlayable = (mime: string | null) => mime !== null && /^(audio|video)\//.test(mime);

/** Most bytes one media response carries; the player simply asks for the next range. */
const MEDIA_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * POST /api/v1/versions/:id/media-url (viewer): a short-lived signed link for playing an audio or
 * video version, because a media element cannot send the bearer header. Access is checked here,
 * once; the link then grants that one version until it expires.
 */
export async function createMediaUrl(
  actor: Actor,
  versionId: string,
  secret: string
): Promise<{ url: string; expiresAt: string }> {
  const { ver } = await withTenantTx(actor.tenantId, (tx) => readableFileVersion(tx, actor, versionId, 'viewer'));
  if (!isPlayable(ver.mimeType)) throw new AppError('version_not_found');
  const { token, expiresAt } = signMediaToken({ tenantId: actor.tenantId, versionId: ver.id, userId: actor.principalId }, secret);
  return { url: `/api/v1/media/${token}`, expiresAt: expiresAt.toISOString() };
}

/** `bytes=a-b`, `bytes=a-`, `bytes=-n` (only the first range of a list); null when absent or malformed. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)(?:,.*)?$/.exec(header ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'unsatisfiable';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

/**
 * GET /api/v1/media/:token (the signed link): the bytes of one audio or video version with HTTP Range
 * support, so a player can seek. One response carries at most 4 MiB; a request for more gets a shorter
 * 206 and the player asks for the rest. Same never-runnable headers as a download.
 */
export async function streamMedia(
  token: string,
  secret: string,
  rangeHeader: string | undefined,
  deps: Pick<FileDeps, 'storage'>
): Promise<{ status: 200 | 206 | 416; bytes: Uint8Array; headers: Record<string, string> }> {
  const claims = verifyMediaToken(token, secret);
  if (!claims) throw new AppError('version_not_found');
  // Every request re-checks the person the link was issued to: removed from the
  // workspace or the space since, the link stops working at once.
  let actor: Actor;
  try {
    actor = await actorForUser(claims.tenantId, claims.userId);
  } catch {
    throw new AppError('version_not_found');
  }
  const { ver } = await withTenantTx(claims.tenantId, (tx) => readableFileVersion(tx, actor, claims.versionId, 'viewer'));
  if (!ver || ver.objectKey === null || ver.status === 'withdrawn' || !isPlayable(ver.mimeType)) {
    throw new AppError('version_not_found');
  }
  const size = ver.sizeBytes ?? 0;
  const base: Record<string, string> = {
    'content-type': ver.mimeType!,
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox',
    'cache-control': 'private, no-store',
    'content-disposition': `inline; filename*=UTF-8''${encodeHeaderName(ver.fileName ?? ver.title)}`,
  };
  const range = parseRange(rangeHeader, size);
  if (range === 'unsatisfiable') {
    return { status: 416, bytes: new Uint8Array(), headers: { ...base, 'content-range': `bytes */${size}` } };
  }
  if (range === null && size <= MEDIA_CHUNK_BYTES) {
    // No Range and small: the whole file.
    const bytes = await deps.storage.getRange(claims.tenantId, ver.objectKey, 0, Math.max(size - 1, 0));
    return { status: 200, bytes, headers: { ...base, 'content-length': String(bytes.byteLength) } };
  }
  // No Range on a large file is answered like `bytes=0-`: the first chunk only, so
  // a link holder can't make the api read a whole large file per request.
  const { start, end: wanted } = range ?? { start: 0, end: size - 1 };
  const end = Math.min(wanted, start + MEDIA_CHUNK_BYTES - 1);
  const bytes = await deps.storage.getRange(claims.tenantId, ver.objectKey, start, end);
  return {
    status: 206,
    bytes,
    headers: { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(bytes.byteLength) },
  };
}

/**
 * GET /api/v1/versions/:id/text (viewer, on the published version; any version for an editor):
 * the text read from the file, section by section, with no chunks. Not yet read is an empty
 * text with a null page count.
 */
export async function getVersionText(
  actor: Actor,
  versionId: string,
  deps: Pick<FileDeps, 'storage'>
): Promise<VersionText> {
  const { ver } = await withTenantTx(actor.tenantId, (tx) => readableFileVersion(tx, actor, versionId, 'viewer'));
  if (ver.extractedKey === null) {
    return { versionId: ver.id, pageCount: null, ocrUsed: false, sections: [] };
  }
  const { extracted } = await loadFileChunks(deps.storage, actor.tenantId, ver);
  return { versionId: ver.id, pageCount: extracted.pageCount, ocrUsed: extracted.ocrUsed, sections: extracted.sections };
}

/**
 * GET /api/v1/versions/:id/chunks (editor): the extracted text and the chunks
 * as they are, or would be, indexed. Chunks of a version that is not indexed
 * are computed with the same function indexing uses, never stored: only
 * indexed versions have rows in `chunks`.
 */
export async function getVersionChunks(
  actor: Actor,
  versionId: string,
  deps: Pick<FileDeps, 'storage'>
): Promise<ChunkInspector> {
  const { ver, doc } = await withTenantTx(actor.tenantId, (tx) => readableFileVersion(tx, actor, versionId, 'editor'));
  const indexed = doc.indexedVersionId === ver.id;
  if (ver.extractedKey === null) {
    return { versionId: ver.id, indexed, ready: false, pageCount: null, ocrUsed: false, sections: [], chunks: [] };
  }
  const { extracted, chunks: raw } = await loadFileChunks(deps.storage, actor.tenantId, ver);
  return {
    versionId: ver.id,
    indexed,
    ready: true,
    pageCount: extracted.pageCount,
    ocrUsed: extracted.ocrUsed,
    sections: extracted.sections,
    chunks: raw.map((c) => ({
      ordinal: c.ordinal,
      headingPath: c.headingPath,
      pageFrom: c.pageFrom ?? null,
      pageTo: c.pageTo ?? null,
      text: c.text,
      tokenCount: c.tokenCount,
    })),
  };
}
