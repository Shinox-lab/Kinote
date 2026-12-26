import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, type z } from 'zod';
import { AppError, PartnerAccountSchema, PartnerExternalIdSchema, PartnerPeopleSchema, SignInLinkSchema, type PartnerAccount } from '@kinote/contracts';
import { getDb, mapDbError, partnerEvents } from '@kinote/db';
import { forgetSessions } from '../auth/sessions.js';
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
import { makeSignInLink, readPeople, removePerson } from './people.js';

/** Partner calls a minute, whichever credential and whichever client. */
const CALLS_PER_MINUTE = 60;

const codeOf = (err: unknown): string =>
  err instanceof AppError ? err.code : err instanceof ZodError ? 'validation_failed' : (mapDbError(err)?.code ?? 'internal_error');

/** The partner API: a partner opens and runs its clients' accounts. No content is readable here, and no plan or price. */
export function registerPartnerRoutes(
  app: FastifyInstance,
  o: AccountOptions & {
    /** Closes the workspace's live editing sessions, or one person's (best effort). */
    revoke?: (target: { tenantId: string; userId?: string }) => Promise<unknown>;
  }
): void {
  const route = <S extends z.ZodTypeAny>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    action: string,
    answer: S,
    handler: (p: Partner, req: FastifyRequest) => Promise<{ status: number; workspaceId: string; body: z.input<S> }>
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
        // An answer may carry a new key's or link's secret.
        reply.header('cache-control', 'no-store');
        try {
          const { status, workspaceId, body } = await handler(p, req);
          await record('ok', workspaceId);
          return reply.status(status).send(parseReply(answer, body));
        } catch (err) {
          await record(codeOf(err), null);
          throw err;
        }
      },
    });
  const externalIdOf = (req: FastifyRequest) => (req.params as { external_id: string }).external_id;

  /** A call that answers with the account itself. */
  const account = (
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    action: string,
    status: number,
    handler: (p: Partner, req: FastifyRequest) => Promise<PartnerAccount>
  ) =>
    route(method, path, action, PartnerAccountSchema, async (p, req) => {
      const body = await handler(p, req);
      return { status, workspaceId: body.account_id, body };
    });
  /** After people lost their access: nothing in this process, and no open editor, goes on answering them. */
  const signOut = async (req: FastifyRequest, target: { tenantId: string; userId?: string }) => {
    forgetSessions();
    invalidateTenantActors(target.tenantId);
    await o.revoke?.(target).catch((err: unknown) => req.log.error({ err }, 'collab revoke failed'));
  };

  route('POST', '/accounts', 'account.open', PartnerAccountSchema, async (p, req) => {
    const { created, account: body } = await openAccount(p, req.body, o);
    return { status: created ? 201 : 200, workspaceId: body.account_id, body };
  });
  account('GET', '/accounts/:external_id', 'account.read', 200, (p, req) => readAccount(p, externalIdOf(req), o));
  account('POST', '/accounts/:external_id/keys', 'key.issue', 201, (p, req) => issueKey(p, externalIdOf(req), o));
  account('DELETE', '/accounts/:external_id/keys/:key_id', 'key.revoke', 200, (p, req) =>
    revokeKey(p, externalIdOf(req), (req.params as { key_id: string }).key_id, o)
  );
  account('POST', '/accounts/:external_id/suspend', 'account.suspend', 200, async (p, req) => {
    const body = await suspendAccount(p, externalIdOf(req), o);
    await signOut(req, { tenantId: body.account_id });
    return body;
  });
  account('POST', '/accounts/:external_id/resume', 'account.resume', 200, (p, req) => resumeAccount(p, externalIdOf(req), o));
  account('DELETE', '/accounts/:external_id', 'account.close', 200, async (p, req) => {
    const body = await closeAccount(p, externalIdOf(req), o);
    invalidateTreeCache(body.account_id);
    await signOut(req, { tenantId: body.account_id });
    return body;
  });

  route('POST', '/accounts/:external_id/sign-in-links', 'person.link', SignInLinkSchema, async (p, req) => {
    const { workspaceId, link } = await makeSignInLink(p, externalIdOf(req), req.body, o);
    return { status: 201, workspaceId, body: link };
  });
  route('GET', '/accounts/:external_id/people', 'person.list', PartnerPeopleSchema, async (p, req) => {
    const { workspaceId, people } = await readPeople(p, externalIdOf(req));
    return { status: 200, workspaceId, body: people };
  });
  route('DELETE', '/accounts/:external_id/people/:person_ref', 'person.remove', PartnerPeopleSchema, async (p, req) => {
    const { workspaceId, userId, people } = await removePerson(p, externalIdOf(req), (req.params as { person_ref: string }).person_ref);
    await signOut(req, { tenantId: workspaceId, userId });
    return { status: 200, workspaceId, body: people };
  });
}
