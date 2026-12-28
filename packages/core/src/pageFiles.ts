import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { documents, pageFiles, pages, type DbTransaction } from '@kinote/db';
import { embeddedFileIds, openYDoc } from './pageContent.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Writes which files a page shows. The caller holds the document's row, then the page's, and sets `files_listed_at`. */
export async function listPageFiles(tx: DbTransaction, tenantId: string, pageId: string, fileIds: string[]): Promise<void> {
  const ids = [...new Set(fileIds.filter((id) => UUID_RE.test(id)).map((id) => id.toLowerCase()))];
  await tx.delete(pageFiles).where(and(eq(pageFiles.tenantId, tenantId), eq(pageFiles.pageId, pageId)));
  if (ids.length > 0) await tx.insert(pageFiles).values(ids.map((fileId) => ({ tenantId, pageId, fileId })));
}

/** A page's list is made again when the page is newer than it. */
const unlisted = or(isNull(pages.filesListedAt), lt(pages.filesListedAt, pages.liveUpdatedAt));

/**
 * Makes the lists that are missing or older than their page: of `pageIds`, or of any `most` pages of the workspace, the
 * latest changed first. Pages someone else is saving or listing right now are left to them. Answers how many it made.
 */
export async function settlePageFiles(tx: DbTransaction, tenantId: string, which: { pageIds: string[] } | { most: number }): Promise<number> {
  const ids = 'pageIds' in which ? which.pageIds : null;
  if (ids?.length === 0) return 0;
  // The document rows first, as everything else that changes a page takes them.
  const free = await tx
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(pages, and(eq(pages.tenantId, documents.tenantId), eq(pages.documentId, documents.id)))
    .where(and(eq(documents.tenantId, tenantId), unlisted, ids ? inArray(documents.id, ids) : undefined))
    .orderBy(desc(pages.liveUpdatedAt))
    .limit('most' in which ? which.most : ids!.length)
    .for('key share', { of: documents, skipLocked: true });
  if (free.length === 0) return 0;
  const rows = await tx
    .select({ id: pages.documentId, ydocState: pages.ydocState })
    .from(pages)
    .where(and(eq(pages.tenantId, tenantId), unlisted, inArray(pages.documentId, free.map((d) => d.id))))
    .for('update', { skipLocked: true });
  for (const row of rows) {
    let files: string[] = [];
    try {
      files = embeddedFileIds(openYDoc(row.ydocState));
    } catch {
      // A page that can't be opened shows nothing, and must not be tried for ever.
    }
    await listPageFiles(tx, tenantId, row.id, files);
  }
  if (rows.length > 0) {
    await tx
      .update(pages)
      .set({ filesListedAt: sql`greatest(now(), ${pages.liveUpdatedAt})` })
      .where(and(eq(pages.tenantId, tenantId), inArray(pages.documentId, rows.map((r) => r.id))));
  }
  return rows.length;
}
