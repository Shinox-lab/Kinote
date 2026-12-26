import { eq } from 'drizzle-orm';
import type { DbTransaction } from './client.js';
import { partnerAccounts, partnerPeople } from './schema/partners.js';

/**
 * The client's workspace a person was let into by a partner, or null for anyone who signs in to Kinote themselves.
 * `blocked`: the partner took their access away, or suspended or closed the account.
 */
export async function partnerPersonOf(
  tx: Pick<DbTransaction, 'select'>,
  userId: string
): Promise<{ workspaceId: string; blocked: boolean } | null> {
  const [row] = await tx
    .select({
      workspaceId: partnerAccounts.workspaceId,
      removedAt: partnerPeople.removedAt,
      suspendedAt: partnerAccounts.suspendedAt,
      closedAt: partnerAccounts.closedAt,
    })
    .from(partnerPeople)
    .innerJoin(partnerAccounts, eq(partnerAccounts.id, partnerPeople.accountId))
    .where(eq(partnerPeople.userId, userId));
  return row ? { workspaceId: row.workspaceId, blocked: Boolean(row.removedAt ?? row.suspendedAt ?? row.closedAt) } : null;
}
