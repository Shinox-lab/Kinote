import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { chunks, versions, type DbTransaction } from '@kinote/db';
import { deletePlacementIndex } from './placement/derived.js';

/**
 * Takes a document out of the index (Rule 9: removing is fast): every version
 * that is extracting, indexed, indexing, failed, stored or waiting for review becomes `withdrawn`
 * and the document's chunks are deleted. `failed` is included so a withdrawn
 * page can never be revived by Retry (which accepts `failed`, and `withdrawn` only for a file). The caller
 * holds the document lock and clears `indexed_version_id`.
 *
 * `by: 'reviewer'` is someone deciding the text must not be found. `'owner'` is the document going away by itself
 * (deleted, or emptied): each version then keeps what it was in `withdrawn_from`, so bringing it back can undo it. One
 * already out for that reason is marked `emptied`: its text was gone before this.
 */
export async function withdrawLiveVersions(tx: DbTransaction, tenantId: string, documentId: string, by: 'reviewer' | 'owner' = 'reviewer') {
  const ofDocument = and(eq(versions.tenantId, tenantId), eq(versions.documentId, documentId));
  // Marks left by an earlier emptying are not this delete's to undo; a reviewer's word clears them.
  await tx
    .update(versions)
    .set({ withdrawnFrom: by === 'reviewer' ? null : 'emptied' })
    .where(and(ofDocument, eq(versions.status, 'withdrawn'), isNotNull(versions.withdrawnFrom)));
  await tx
    .update(versions)
    .set({ status: 'withdrawn', withdrawnFrom: by === 'owner' ? sql`${versions.status}` : null })
    .where(and(ofDocument, inArray(versions.status, ['extracting', 'indexed', 'indexing', 'failed', 'pending_review', 'stored'])));
  await tx
    .delete(chunks)
    .where(and(eq(chunks.tenantId, tenantId), eq(chunks.documentId, documentId)));
  await deletePlacementIndex(tx, tenantId, documentId);
}
