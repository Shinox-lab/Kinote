import { and, asc, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import {
  rowsOf,
  auditEvents,
  documents,
  enqueueJob,
  pages,
  versions,
  chunks,
  type DbTransaction,
  type DocumentRow,
} from '@kinote/db';
import { AppError } from '@kinote/contracts';
import {
  requireDocumentRole,
  assertValidUuid,
  deletePlacementIndex,
  fileReviewDecision,
  publishStoredVersion,
  type Actor,
  type VersionRow,
} from '@kinote/core';

// Lifecycle rules shared by pages and files: the same document lock order, the
// same review-return table, the same cycle check. Callers hold the document lock.

/**
 * Checks that `parentId` is a live page in `spaceId` that the actor can see,
 * or throws 404 `parent_not_found`. Visibility includes the Inbox rule, so
 * another member's Inbox item behaves exactly like a nonexistent parent (same
 * status, code and message) and can never get children it does not know of.
 * The parent's row is locked against a move until the transaction ends, so
 * nothing lands in the space the parent has just left.
 */
export async function requireVisibleParent(
  tx: DbTransaction,
  actor: Actor,
  parentId: string,
  spaceId: string
): Promise<void> {
  assertValidUuid(parentId, 'parent_not_found');
  const [parentDoc] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, parentId)))
    .for('key share');
  if (
    !parentDoc ||
    parentDoc.spaceId !== spaceId ||
    parentDoc.kind !== 'page' ||
    parentDoc.archivedAt !== null
  ) {
    throw new AppError('parent_not_found');
  }
  await requireDocumentRole(tx, actor, parentDoc, 'viewer', { notFound: 'parent_not_found' });
}

/**
 * Takes a document out of the index (Rule 9: removing is fast): every version
 * that is extracting, indexed, indexing, failed, stored or waiting for review becomes `withdrawn`
 * and the document's chunks are deleted. `failed` is included so a withdrawn
 * page can never be revived by Retry (which accepts `failed`, and `withdrawn` only for a file). The caller
 * holds the document lock and clears `indexed_version_id`.
 */
export async function withdrawLiveVersions(tx: DbTransaction, tenantId: string, documentId: string) {
  await tx
    .update(versions)
    .set({ status: 'withdrawn' })
    .where(
      and(
        eq(versions.tenantId, tenantId),
        eq(versions.documentId, documentId),
        inArray(versions.status, ['extracting', 'indexed', 'indexing', 'failed', 'pending_review', 'stored'])
      )
    );
  await tx
    .delete(chunks)
    .where(and(eq(chunks.tenantId, tenantId), eq(chunks.documentId, documentId)));
  await deletePlacementIndex(tx, tenantId, documentId);
}

/**
 * Puts a file's `withdrawn` version back on its way into search, under the review rule every file
 * version follows: read again when its text never was, else waiting for review, kept for download
 * when it has no text, or queued for indexing. The caller holds the document lock and has checked
 * that the source did not remove the file.
 */
export async function requeueWithdrawnFile(tx: DbTransaction, doc: DocumentRow, ver: VersionRow): Promise<void> {
  const { tenantId } = doc;
  const set = (values: Partial<VersionRow>) =>
    tx.update(versions).set(values).where(and(eq(versions.tenantId, tenantId), eq(versions.id, ver.id)));

  // Never read (or it failed to): the review rule is applied once its text is there.
  if (ver.extractedKey === null && !ver.noText) {
    await set({ status: 'extracting', error: null });
    await enqueueJob(tx, { tenantId, queue: 'file.extract', idempotencyKey: `extract:${ver.id}`, payload: { versionId: ver.id } });
    return;
  }
  const { createdByType, createdBy } = ver;
  if (await fileReviewDecision(tx, { tenantId, spaceId: doc.spaceId, createdByType, createdBy })) {
    await set({ status: 'pending_review', indexedAt: null, ...(ver.noText ? {} : { error: null }) });
    return;
  }
  if (ver.noText) {
    await publishStoredVersion(tx, tenantId, doc, ver.id);
    return;
  }
  await set({ status: 'indexing', error: null });
  await enqueueJob(tx, { tenantId, queue: 'version.index', idempotencyKey: `index:${ver.id}`, payload: { versionId: ver.id } });
}

/**
 * The version a restored file comes back with: the newest one archiving took out. Null when there is
 * none, or when a reviewer withdrew the file and nobody has put it back since: restoring must not undo that.
 */
export async function versionToRestore(tx: DbTransaction, doc: DocumentRow): Promise<VersionRow | null> {
  const { tenantId } = doc;
  const [ver] = await tx
    .select()
    .from(versions)
    .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, doc.id), eq(versions.status, 'withdrawn')))
    .orderBy(desc(versions.number))
    .limit(1);
  if (!ver) return null;
  const lastEvent = async (type: string, subjectId: string) => {
    const [event] = await tx
      .select({ at: auditEvents.createdAt })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.tenantId, tenantId),
          eq(auditEvents.type, type),
          eq(auditEvents.subjectId, subjectId),
          gt(auditEvents.createdAt, ver.createdAt)
        )
      )
      .orderBy(desc(auditEvents.createdAt))
      .limit(1);
    return event?.at ?? null;
  };
  const withdrawn = await lastEvent('file.withdrawn', doc.id);
  if (withdrawn === null) return ver;
  const putBack = await lastEvent('version.retried', ver.id);
  return putBack !== null && putBack > withdrawn ? ver : null;
}

/**
 * True when `pageId` is `targetParentId` or one of its ancestors, i.e. moving
 * the page under the target parent would create a cycle. Walks up from the
 * target parent with a recursive CTE (UNION, so a corrupt cyclic chain still
 * terminates) instead of loading the tenant's documents.
 */
export async function wouldCreateCycle(
  tx: DbTransaction,
  tenantId: string,
  pageId: string,
  targetParentId: string
): Promise<boolean> {
  const result = await tx.execute(sql`
    WITH RECURSIVE ancestors AS (
      SELECT d.id, d.parent_id
      FROM documents d
      WHERE d.tenant_id = ${tenantId}::uuid AND d.id = ${targetParentId}::uuid
      UNION
      SELECT p.id, p.parent_id
      FROM documents p
      JOIN ancestors a ON p.id = a.parent_id
      WHERE p.tenant_id = ${tenantId}::uuid
    )
    SELECT EXISTS (SELECT 1 FROM ancestors WHERE id = ${pageId}::uuid) AS cycle
  `);
  const [row] = rowsOf<{ cycle: boolean | string }>(result);
  return row?.cycle === true || row?.cycle === 't';
}

/**
 * Everything below a page in its space, at any depth and deleted documents
 * too, each row locked. A level's rows are locked before the next level is
 * read, so a document being added below one of them is waited for and seen
 * (see `requireVisibleParent`). The caller holds the page's own lock.
 */
export async function lockContents(tx: DbTransaction, page: DocumentRow): Promise<DocumentRow[]> {
  const found = new Map<string, DocumentRow>();
  let parents = [page.id];
  while (parents.length > 0) {
    const level = await tx
      .select()
      .from(documents)
      .where(and(eq(documents.tenantId, page.tenantId), eq(documents.spaceId, page.spaceId), inArray(documents.parentId, parents)))
      .orderBy(asc(documents.id))
      .for('update');
    const fresh = level.filter((d) => d.id !== page.id && !found.has(d.id));
    for (const d of fresh) found.set(d.id, d);
    parents = fresh.map((d) => d.id);
  }
  return [...found.values()];
}

/** `slug`, or the first of `slug-2`, `slug-3`… no other page has in the space (and scope: see `pageSlugScope`). */
export async function freePageSlug(tx: DbTransaction, tenantId: string, place: { spaceId: string; slugScope: string }, slug: string): Promise<string> {
  const rows = await tx
    .select({ slug: pages.slug })
    .from(pages)
    .where(
      and(
        eq(pages.tenantId, tenantId),
        eq(pages.spaceId, place.spaceId),
        eq(pages.slugScope, place.slugScope),
        or(eq(pages.slug, slug), sql`starts_with(${pages.slug}, ${`${slug}-`})`)
      )
    );
  const taken = new Set(rows.map((r) => r.slug));
  let free = slug;
  for (let n = 2; taken.has(free); n++) free = `${slug}-${n}`;
  return free;
}
