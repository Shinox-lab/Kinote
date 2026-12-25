import type { FastifyRequest } from 'fastify';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { getDb, partnerCredentials, partners } from '@kinote/db';
import { AppError } from '@kinote/contracts';
import { bearerToken, LAST_USED_EVERY_MS, type PartnerAuth } from './actor.js';
import { parsePartnerCredential } from './agentTokens.js';

/**
 * The partner behind a request's bearer credential. Every failure is the same 401: a malformed credential, an
 * unknown one, one whose partner id was changed, a revoked one. `last_used_at` moves at most once a minute.
 */
export async function resolvePartner(req: FastifyRequest): Promise<PartnerAuth> {
  const raw = bearerToken(req);
  const parsed = raw ? parsePartnerCredential(raw) : null;
  if (!parsed) throw new AppError('unauthenticated');
  const [found] = await getDb()
    .select({ credentialId: partnerCredentials.id, partnerId: partners.id, partnerKey: partners.key, serviceUserId: partners.serviceUserId })
    .from(partnerCredentials)
    .innerJoin(partners, eq(partners.id, partnerCredentials.partnerId))
    .where(
      and(
        eq(partnerCredentials.tokenHash, parsed.hash),
        eq(partnerCredentials.partnerId, parsed.partnerId),
        isNull(partnerCredentials.revokedAt)
      )
    );
  if (!found) throw new AppError('unauthenticated');
  const now = new Date();
  await getDb()
    .update(partnerCredentials)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(partnerCredentials.id, found.credentialId),
        or(isNull(partnerCredentials.lastUsedAt), lt(partnerCredentials.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS)))
      )
    );
  return found;
}
