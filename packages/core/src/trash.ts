import { and, asc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import { documents, enqueueJob, suggestions, versions, writeAuditEvent, type DbTransaction, type DocumentRow } from '@kinote/db';
import type { Actor } from './permissions.js';
import { publishStoredVersion } from './files/publish.js';
import { withdrawLiveVersions } from './withdraw.js';

// Trash: a deleted document keeps its row, its place and its versions. `documents.trash_id` says which delete took it,
// and `versions.withdrawn_from` what each version was, so that restoring can put back exactly what was there.

/** How long after a delete the person who did it may undo it without review. */
export const UNDO_WINDOW_MS = 60 * 60 * 1000;

/**
 * Puts one document in Trash, as part of the delete of `trashId`: out of search, its open suggestions stale. The caller
 * holds its lock, has checked who may, and does the same to what is inside it.
 */
export async function putInTrash(tx: DbTransaction, actor: Actor, doc: DocumentRow, trashId: string, payload: Record<string, unknown> = {}): Promise<DocumentRow> {
  const { tenantId } = actor;
  const mine = and(eq(documents.tenantId, tenantId), eq(documents.id, doc.id));
  const [latest] =
    doc.kind === 'page' && doc.latestVersionId
      ? await tx.select({ status: versions.status }).from(versions).where(and(eq(versions.tenantId, tenantId), eq(versions.id, doc.latestVersionId)))
      : [];
  await withdrawLiveVersions(tx, tenantId, doc.id, 'owner');
  if (doc.kind === 'page') {
    await tx
      .update(suggestions)
      .set({ status: 'stale' })
      .where(and(eq(suggestions.tenantId, tenantId), eq(suggestions.documentId, doc.id), eq(suggestions.status, 'open')));
  }
  const [updated] = await tx
    .update(documents)
    .set({ archivedAt: new Date(), trashId, trashedByType: actor.principalType, trashedBy: actor.principalId, indexedVersionId: null, publishedVersionId: null })
    .where(mine)
    .returning();
  await writeAuditEvent(tx, {
    tenantId,
    type: doc.kind === 'page' ? 'page.archived' : 'file.archived',
    actorType: actor.principalType,
    actorId: actor.principalId,
    subjectType: doc.kind,
    subjectId: doc.id,
    payload: {
      // What an agent bringing a page back needs: `latestApproved` is false when its last text was held, refused or withdrawn.
      ...(doc.kind === 'page' ? { wasSearchable: doc.indexedVersionId !== null, latestApproved: latest?.status === 'indexed' || latest?.status === 'indexing' } : {}),
      ...(trashId !== doc.id ? { trashId } : {}),
      ...payload,
    },
  });
  return updated!;
}

/** The columns of a document that is out of Trash. */
export const OUT_OF_TRASH = { archivedAt: null, trashId: null, trashedByType: null, trashedBy: null } as const;

/**
 * For a document taken out of Trash by itself: what else its delete took no longer hangs on it, so each is listed in
 * Trash on its own, and its versions forget what they were.
 */
export async function leaveRestInTrash(tx: DbTransaction, doc: DocumentRow): Promise<void> {
  await tx
    .update(documents)
    .set({ trashId: null })
    .where(and(eq(documents.tenantId, doc.tenantId), eq(documents.trashId, doc.id), ne(documents.id, doc.id)));
  await forgetDelete(tx, doc);
}

/** States a delete takes a version out of. (`emptied` marks text a page lost before: see `withdrawLiveVersions`.) */
const TAKEN_FROM = ['extracting', 'indexed', 'indexing', 'failed', 'pending_review', 'stored'] as const;
type Taken = (typeof TAKEN_FROM)[number];

const takenBy = (doc: DocumentRow) =>
  and(eq(versions.tenantId, doc.tenantId), eq(versions.documentId, doc.id), eq(versions.status, 'withdrawn'), isNotNull(versions.withdrawnFrom), inArray(versions.withdrawnFrom, [...TAKEN_FROM]));

async function forgetDelete(tx: DbTransaction, doc: DocumentRow): Promise<void> {
  await tx.update(versions).set({ withdrawnFrom: null }).where(takenBy(doc));
}

/**
 * Takes one document out of Trash, to `parentId`. With `asItWas`, every version is again what it was: approved text goes
 * back into search, a waiting change waits. Without, only the newest waits for review and the rest stay out, so nothing
 * is searchable without someone approving it. What a source removed stays out. The caller holds the lock and has decided
 * both. Answers whether text now waits that nobody can find meanwhile.
 */
export async function takeFromTrash(tx: DbTransaction, actor: Actor, doc: DocumentRow, to: { parentId: string | null; asItWas: boolean }): Promise<boolean> {
  const { tenantId } = doc;
  const mine = and(eq(documents.tenantId, tenantId), eq(documents.id, doc.id));
  const [back] = await tx.update(documents).set({ ...OUT_OF_TRASH, parentId: to.parentId }).where(mine).returning();
  const taken = doc.sourceDeletedAt === null ? await tx.select().from(versions).where(takenBy(doc)).orderBy(asc(versions.number)) : [];
  const newest = taken.at(-1);
  const returning = to.asItWas ? taken : newest ? [newest] : [];

  let waits = false;
  let found = false;
  for (const ver of returning) {
    const was = ver.withdrawnFrom as Taken;
    const status: Taken = to.asItWas || was === 'extracting' ? (was === 'indexed' ? 'indexing' : was) : 'pending_review';
    await tx
      .update(versions)
      // A file renamed since keeps its new name when the version is indexed.
      .set({ status, withdrawnFrom: null, ...(doc.kind === 'file' ? { title: doc.title } : {}), ...(status === 'pending_review' ? { indexedAt: null, error: null } : {}) })
      .where(and(eq(versions.tenantId, tenantId), eq(versions.id, ver.id)));
    if (status === 'pending_review') waits = true;
    else found = true;
    if (status === 'indexing' || status === 'extracting') {
      const [queue, key] = status === 'indexing' ? ['version.index', 'index'] : ['file.extract', 'extract'];
      await enqueueJob(tx, { tenantId, queue, idempotencyKey: `${key}:${ver.id}`, payload: { versionId: ver.id } });
    }
    if (status === 'stored') await publishStoredVersion(tx, tenantId, back!, ver.id);
    // It can be opened again at once, before search has caught up.
    else if (was === 'indexed' && status === 'indexing' && doc.kind === 'file') await tx.update(documents).set({ publishedVersionId: ver.id }).where(mine);
  }
  await forgetDelete(tx, doc);
  await writeAuditEvent(tx, {
    tenantId,
    type: doc.kind === 'page' ? 'page.restored' : 'file.restored',
    actorType: actor.principalType,
    actorId: actor.principalId,
    subjectType: doc.kind,
    subjectId: doc.id,
    payload: { parentId: to.parentId },
  });
  return waits && !found;
}
