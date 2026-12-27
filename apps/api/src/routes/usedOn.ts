import { and, asc, countDistinct, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import { documents, pageFiles, rowsOf, spaces, withTenantTx, type DbTransaction } from '@kinote/db';
import { ContentsIdsRequestSchema, type UsedOnResponse } from '@kinote/contracts';
import { settlePageFiles, type Actor } from '@kinote/core';
import { spaceOfDocument, visibleDocuments } from './connections.js';
import { pickItems } from './contents.js';

const NAMED = 20;
/** Pages whose list is not up to date yet that one question brings up to date; the worker does the rest. */
const SETTLE = 50;

/** These documents and everything live inside them. */
async function withInside(tx: DbTransaction, tenantId: string, ids: string[]): Promise<string[]> {
  const list = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const res = await tx.execute(sql`
    WITH RECURSIVE down AS (
      SELECT d.id FROM documents d WHERE d.tenant_id = ${tenantId}::uuid AND d.id IN (${list})
      UNION
      SELECT c.id FROM documents c JOIN down ON c.parent_id = down.id WHERE c.tenant_id = ${tenantId}::uuid AND c.archived_at IS NULL
    )
    SELECT id FROM down
  `);
  return rowsOf<{ id: string }>(res).map((r) => r.id);
}

/**
 * `POST /contents/used-on`: the live pages that show any of these files, or a file inside these folders, in their text;
 * pages that are among them or inside them are left out. Pages the caller can't open are only said to exist (`hidden`).
 */
export async function getUsedOn(actor: Actor, input: unknown): Promise<UsedOnResponse> {
  const { ids } = ContentsIdsRequestSchema.parse(input);
  return withTenantTx(actor.tenantId, async (tx) => {
    const { picked } = await pickItems(tx, actor, ids);
    const visible = await visibleDocuments(tx, actor);
    if (picked.length === 0 || !visible) return { pages: [], count: 0, hidden: false };
    await settlePageFiles(tx, actor.tenantId, { most: SETTLE });

    const all = await withInside(tx, actor.tenantId, picked.map((d) => d.id));
    const shows = and(eq(pageFiles.tenantId, actor.tenantId), inArray(pageFiles.fileId, all), notInArray(pageFiles.pageId, all));
    const page = and(eq(documents.tenantId, pageFiles.tenantId), eq(documents.id, pageFiles.pageId));
    const found = await tx
      .selectDistinct({ id: documents.id, title: documents.title, icon: documents.icon, spaceId: spaces.id, spaceName: spaces.name })
      .from(pageFiles)
      .innerJoin(documents, page)
      .innerJoin(spaces, spaceOfDocument)
      .where(and(shows, visible))
      .orderBy(asc(documents.title), asc(documents.id));
    const [total] = await tx
      .select({ n: countDistinct(pageFiles.pageId) })
      .from(pageFiles)
      .innerJoin(documents, page)
      .innerJoin(spaces, spaceOfDocument)
      .where(and(shows, isNull(documents.archivedAt), isNull(spaces.archivedAt)));
    return { pages: found.slice(0, NAMED), count: found.length, hidden: (total?.n ?? 0) > found.length };
  });
}
