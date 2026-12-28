import { and, eq, inArray, sql } from 'drizzle-orm';
import { partnerAccounts, type DbTransaction } from '@kinote/db';
import { AppError } from '@kinote/contracts';
import type { Actor } from './permissions.js';

/** Whether the page is one of the folders a partner account was opened with. */
export async function isFixedFolder(tx: DbTransaction, tenantId: string, pageId: string): Promise<boolean> {
  return hasFixedFolder(tx, tenantId, [pageId]);
}

/** The ids of every folder a partner account was opened with; none for a workspace that is not a partner's. */
export async function fixedFolderIds(tx: DbTransaction, tenantId: string): Promise<Set<string>> {
  const [row] = await tx.select({ folders: partnerAccounts.folders }).from(partnerAccounts).where(eq(partnerAccounts.workspaceId, tenantId));
  return new Set(Object.values(row?.folders ?? {}).map((id) => id.toLowerCase()));
}

async function hasFixedFolder(tx: DbTransaction, tenantId: string, pageIds: string[]): Promise<boolean> {
  const [row] = await tx
    .select({ id: partnerAccounts.id })
    .from(partnerAccounts)
    .where(
      and(
        eq(partnerAccounts.workspaceId, tenantId),
        sql`EXISTS (SELECT 1 FROM jsonb_each_text(${partnerAccounts.folders}) f WHERE ${inArray(sql`f.value`, pageIds.map((id) => id.toLowerCase()))})`
      )
    );
  return row !== undefined;
}

/**
 * Refuses (`folder_fixed`) to rename, move or delete a partner account's folder: the partner's key puts content under
 * it by its id. People only; what the key does to its own folders is the partner's business. Takes the page and, where
 * its contents go with it, their ids too.
 */
export async function assertNotFixedFolder(tx: DbTransaction, actor: Actor, ...pageIds: string[]): Promise<void> {
  if (actor.principalType === 'user' && pageIds.length > 0 && (await hasFixedFolder(tx, actor.tenantId, pageIds))) throw new AppError('folder_fixed');
}
