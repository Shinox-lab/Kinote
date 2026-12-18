import { and, eq, sql } from 'drizzle-orm';
import { agentTokens, withTenantTx } from '@kinote/db';

/** Why a key that was found was still turned away at sign-in. */
export type RefusalReason = 'expired' | 'revoked' | 'agent_disabled' | 'owner_left';

/**
 * Notes on the key that it was turned away, and why: the time, the reason, and a count for the UTC day (reset when
 * the day changes). One row update, so a client retrying in a loop costs no more than that; never an audit row.
 * Never throws: the caller has already decided the 401, and a failed note must not change or slow it.
 */
export async function recordRefusal(tenantId: string, tokenId: string, reason: RefusalReason, now: Date): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  try {
    await withTenantTx(tenantId, (tx) =>
      tx
        .update(agentTokens)
        .set({
          lastRefusedAt: now,
          lastRefusedReason: reason,
          refusedDay: day,
          refusedCount: sql`CASE WHEN ${agentTokens.refusedDay} = ${day}::date THEN ${agentTokens.refusedCount} + 1 ELSE 1 END`,
        })
        .where(and(eq(agentTokens.tenantId, tenantId), eq(agentTokens.id, tokenId)))
    );
  } catch {
    // Best effort only: see above.
  }
}

/**
 * The reason a found key is refused at `now`, or null when it may sign in. A browser sign-in key's short access
 * token expiring is routine (the client refreshes in place), so for those it counts as expired only once the
 * refresh token has expired too; until then the 401 is still answered, but not recorded.
 */
export function refusalOf(
  token: { revokedAt: Date | null; expiresAt: Date | null; refreshTokenHash: string | null; refreshExpiresAt: Date | null },
  agentDisabled: boolean,
  ownerPresent: boolean,
  now: Date
): { refused: boolean; record: RefusalReason | null } {
  if (token.revokedAt) return { refused: true, record: 'revoked' };
  if (token.expiresAt && token.expiresAt <= now) {
    const refreshable = token.refreshTokenHash !== null && token.refreshExpiresAt !== null && token.refreshExpiresAt > now;
    return { refused: true, record: refreshable ? null : 'expired' };
  }
  if (agentDisabled) return { refused: true, record: 'agent_disabled' };
  if (!ownerPresent) return { refused: true, record: 'owner_left' };
  return { refused: false, record: null };
}
