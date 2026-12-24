import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { getDb, KEEP_CLOSED_DAYS, partnerAccounts, partnerEvents, withTenantTx } from '@kinote/db';
import type { ObjectStorage } from '@kinote/shared';

type Log = { error: (obj: object, msg: string) => void };

/** How often the worker looks for closed partner accounts to erase (and once when it starts). */
export const PARTNER_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Closed long enough ago, by the database's clock (purge_partner_workspace checks the same). */
const due = and(
  isNotNull(partnerAccounts.closedAt),
  sql`${partnerAccounts.closedAt} <= now() - make_interval(days => ${KEEP_CLOSED_DAYS})`
);

/**
 * Erases every partner account closed KEEP_CLOSED_DAYS ago or more: its stored files first, then every row. The
 * account's row stays locked throughout, so it cannot be restored with its files half gone, and a second worker
 * passes it by. If anything fails its rows stay, and the next sweep tries again.
 */
export async function runPartnerPurge(deps: { storage: ObjectStorage; log: Log }): Promise<{ erased: number }> {
  const candidates = await getDb().select({ id: partnerAccounts.id }).from(partnerAccounts).where(due);
  let erased = 0;
  for (const { id } of candidates) {
    try {
      const done = await getDb().transaction(async (tx) => {
        const [account] = await tx
          .select()
          .from(partnerAccounts)
          .where(and(eq(partnerAccounts.id, id), due))
          .for('update', { skipLocked: true });
        if (!account) return false;
        await deps.storage.deleteAll(account.workspaceId);
        await withTenantTx(
          account.workspaceId,
          () => tx.execute(sql`SELECT public.purge_partner_workspace(${account.workspaceId}::uuid)`),
          tx
        );
        await tx.insert(partnerEvents).values({
          partnerId: account.partnerId,
          action: 'account.erase',
          externalId: account.externalId,
          workspaceId: account.workspaceId,
          outcome: 'ok',
        });
        return true;
      });
      if (done) erased++;
    } catch (err) {
      deps.log.error({ err, partnerAccountId: id }, 'erasing a closed partner account failed; the next sweep tries again');
    }
  }
  return { erased };
}
