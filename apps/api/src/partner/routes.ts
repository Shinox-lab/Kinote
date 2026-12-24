import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AppError, PartnerExternalIdSchema, PartnerAccountSchema, type PartnerAccount } from '@kinote/contracts';
import { getDb, mapDbError, partnerEvents } from '@kinote/db';
import { parseReply } from '../reply.js';
import { requestLimit } from '../usageLimits.js';
import { invalidateTenantActors } from '../auth/actor.js';
import { invalidateTreeCache } from '../treeCache.js';
import {
  closeAccount,
  issueKey,
  openAccount,
  readAccount,
  resumeAccount,
  revokeKey,
  suspendAccount,
  type AccountOptions,
  type Partner,
} from './accounts.js';

/** Partner calls a minute, whichever credential and whichever client. */
const CALLS_PER_MINUTE = 60;

const codeOf = (err: unknown): string =>
  err instanceof AppError ? err.code : err instanceof ZodError ? 'validation_failed' : (mapDbError(err)?.code ?? 'internal_error');

/** The partner API: a partner opens and runs its clients' accounts. No content is readable here, and no plan or price. */
export function registerPartnerRoutes(
  app: FastifyInstance,
  o: AccountOptions & {
    /** Closes the workspace's live editing sessions (best effort). */
    revokeTenant?: (tenantId: string) => Promise<unknown>;
  }
): void {
  const route = (
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    action: string,
    handler: (p: Partner, req: FastifyRequest) => Promise<{ status: number; account: PartnerAccount }>
  ) =>
    app.route({
      method,
      url: `/api/v1/partner${path}`,
      config: { auth: 'partner' },
      onRequest: requestLimit('partner', CALLS_PER_MINUTE),
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        const p = req.partner;
        if (!p) throw new AppError('unauthenticated');
        const named = (req.params as { external_id?: string }).external_id ?? (req.body as { external_id?: unknown } | undefined)?.external_id;
        const externalId = PartnerExternalIdSchema.safeParse(named).data ?? null;
        /** Who did what to which client, and how it ended. Losing a line never fails the call. */
        const record = (outcome: string, workspaceId: string | null) =>
          getDb()
            .insert(partnerEvents)
            .values({ partnerId: p.partnerId, credentialId: p.credentialId, action, externalId, workspaceId, outcome })
            .then(
              () => undefined,
              (err: unknown) => req.log.error({ err }, 'partner event not recorded')
            );
        // An answer may carry a new key's secret.
        reply.header('cache-control', 'no-store');
        try {
          const { status, account } = await handler(p, req);
          await record('ok', account.account_id);
          return reply.status(status).send(parseReply(PartnerAccountSchema, account));
        } catch (err) {
          await record(codeOf(err), null);
          throw err;
        }
      },
    });
  const externalIdOf = (req: FastifyRequest) => (req.params as { external_id: string }).external_id;

  route('POST', '/accounts', 'account.open', async (p, req) => {
    const { created, account } = await openAccount(p, req.body, o);
    return { status: created ? 201 : 200, account };
  });
  route('GET', '/accounts/:external_id', 'account.read', async (p, req) => ({
    status: 200,
    account: await readAccount(p, externalIdOf(req), o),
  }));
  route('POST', '/accounts/:external_id/keys', 'key.issue', async (p, req) => ({
    status: 201,
    account: await issueKey(p, externalIdOf(req), o),
  }));
  route('DELETE', '/accounts/:external_id/keys/:key_id', 'key.revoke', async (p, req) => ({
    status: 200,
    account: await revokeKey(p, externalIdOf(req), (req.params as { key_id: string }).key_id, o),
  }));
  route('POST', '/accounts/:external_id/suspend', 'account.suspend', async (p, req) => ({
    status: 200,
    account: await suspendAccount(p, externalIdOf(req), o),
  }));
  route('POST', '/accounts/:external_id/resume', 'account.resume', async (p, req) => ({
    status: 200,
    account: await resumeAccount(p, externalIdOf(req), o),
  }));
  route('DELETE', '/accounts/:external_id', 'account.close', async (p, req) => {
    const account = await closeAccount(p, externalIdOf(req), o);
    invalidateTenantActors(account.account_id);
    invalidateTreeCache(account.account_id);
    await o.revokeTenant?.(account.account_id).catch((err: unknown) => req.log.error({ err }, 'collab revoke failed'));
    return { status: 200, account };
  });
}
