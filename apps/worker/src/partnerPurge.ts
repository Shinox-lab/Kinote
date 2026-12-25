import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { getDb, KEEP_CLOSED_DAYS, partnerAccounts, partnerEvents, withTenantTx } from '@kinote/db';
import type { ObjectStorage } from '@kinote/shared';

type Log = { error: (obj: object, msg: string) => void };

/** How often the worker looks for closed partner accounts to erase (and once when it starts). */
export const PARTNER_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Closed long enough ago to look at; assert_partner_purge_due in the database has the last word. */
const due = and(
  isNotNull(partnerAccounts.closedAt),
  sql`${partnerAccounts.closedAt} <= now() - make_interval(days => ${KEEP_CLOSED_DAYS})`
);

/**
 * Erases every partner account closed KEEP_CLOSED_DAYS ago or more: its stored files first, then every row. The
 * account's and the workspace's rows stay locked throughout, so neither `partner restore` nor an undelete by hand can
 * bring it back with its files half gone, and a second worker passes it by. If anything fails its rows stay, and the next sweep tries again.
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
        await withTenantTx(
          account.workspaceId,
          async () => {
            // Before any file goes: a workspace staff brought back by hand is refused here.
            await tx.execute(sql`SELECT public.assert_partner_purge_due(${account.workspaceId}::uuid)`);
            await deps.storage.deleteAll(account.workspaceId);
            await tx.execute(sql`SELECT public.purge_partner_workspace(${account.workspaceId}::uuid)`);
          },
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
