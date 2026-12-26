import { and, eq, sql } from 'drizzle-orm';
import { partnerAccounts, type DbTransaction } from '@kinote/db';
import { AppError } from '@kinote/contracts';
import type { Actor } from './permissions.js';

/** Whether the page is one of the folders a partner account was opened with. */
export async function isFixedFolder(tx: DbTransaction, tenantId: string, pageId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: partnerAccounts.id })
    .from(partnerAccounts)
    .where(
      and(
        eq(partnerAccounts.workspaceId, tenantId),
        sql`EXISTS (SELECT 1 FROM jsonb_each_text(${partnerAccounts.folders}) f WHERE f.value = ${pageId.toLowerCase()})`
      )
    );
  return row !== undefined;
}

/**
 * Refuses (`folder_fixed`) to rename, move or delete a partner account's folder: the partner's key puts content under
 * it by its id. People only; what the key does to its own folders is the partner's business.
 */
export async function assertNotFixedFolder(tx: DbTransaction, actor: Actor, pageId: string): Promise<void> {
  if (actor.principalType === 'user' && (await isFixedFolder(tx, actor.tenantId, pageId))) throw new AppError('folder_fixed');
}
