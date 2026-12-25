import { and, eq } from 'drizzle-orm';
import * as Y from 'yjs';
import { documents, type DbTransaction, pagePendingContributors, pages, versions, withTenantTx, type DocumentRow } from '@kinote/db';
import { AppError } from '@kinote/contracts';
import { capturesAlwaysReviewed, docFingerprint, readLiveBlocks, takePageSnapshot, type VersionRow } from '@kinote/core';
import { documentName, type BlockLike, type CollabClient } from '@kinote/shared';

/** A page whose live content and latest version are the same thing. */
export interface SettledPage {
  doc: DocumentRow;
  latest: VersionRow | null;
  title: string;
  blocks: BlockLike[];
  /** `docFingerprint` of the content above: an edit planned from it is refused once the page moved on. */
  fingerprint: string;
}

/** How often a page someone is typing on is saved again before it is taken as it is. */
const ROUNDS = 3;

/**
 * Saves what was typed on a page and is not a version yet, then reads the page: the version number then names exactly
 * the content returned. The version is made as the person who typed, like the one the page would get by itself a
 * little later. A page a person emptied gets no version (no page does), so its latest one is still the text before.
 */
export async function settlePage(collab: CollabClient, tenantId: string, pageId: string): Promise<SettledPage> {
  await collab.flush(documentName(tenantId, pageId));
  for (let round = 1; ; round++) {
    const page = await readPage(tenantId, pageId);
    if (!page.changed || page.doc.archivedAt || round > ROUNDS) return page;
    const saved = await takePageSnapshot({ tenantId, pageId, reason: 'quiet', manual: false, ...(await authorOf(tenantId, page.doc)) });
    if (!saved) return page;
  }
}

async function readPage(tenantId: string, pageId: string): Promise<SettledPage & { changed: boolean }> {
  return withTenantTx(tenantId, async (tx) => {
    // The row lock keeps a version from being made between the reads below.
    const [doc] = await tx.select().from(documents).where(and(eq(documents.tenantId, tenantId), eq(documents.id, pageId))).for('share');
    const [row] = await tx
      .select({ ydocState: pages.ydocState, changed: pages.liveChangedSinceSnapshot })
      .from(pages)
      .where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)));
    const live = await readLiveBlocks(tx, tenantId, pageId);
    if (!doc || !row || !live) throw new AppError('page_not_found');
    const [latest = null] = doc.latestVersionId
      ? await tx.select().from(versions).where(and(eq(versions.tenantId, tenantId), eq(versions.id, doc.latestVersionId)))
      : [];
    return { doc, latest, title: live.title || doc.title, blocks: live.blocks, fingerprint: fingerprintOf(row.ydocState), changed: row.changed };
  });
}

function fingerprintOf(ydocState: Uint8Array): string {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, ydocState);
  return docFingerprint(ydoc);
}

/** The stored page's fingerprint now, to compare with a settled one under the page's lock. */
export async function pageFingerprint(tx: DbTransaction, tenantId: string, pageId: string): Promise<string | null> {
  const [row] = await tx.select({ ydocState: pages.ydocState }).from(pages).where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)));
  return row ? fingerprintOf(row.ydocState) : null;
}

/** Whose version it is: a person who changed the page since the last one, else the agent that did, else who made it. */
async function authorOf(tenantId: string, doc: DocumentRow) {
  return withTenantTx(tenantId, async (tx) => {
    const pending = await tx
      .select({ type: pagePendingContributors.principalType, id: pagePendingContributors.principalId })
      .from(pagePendingContributors)
      .where(and(eq(pagePendingContributors.tenantId, tenantId), eq(pagePendingContributors.pageId, doc.id)));
    const author = pending.find((p) => p.type === 'user') ?? pending[0] ?? { type: doc.createdByType === 'agent' ? ('agent' as const) : ('user' as const), id: doc.createdBy };
    let forceReview = false;
    for (const p of pending) forceReview ||= await capturesAlwaysReviewed(tx, { tenantId, type: p.type, id: p.id });
    return { actorType: author.type, actorId: author.id, forceReview };
  });
}
