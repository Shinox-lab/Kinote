import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '@kinote/contracts';
import { chargeAiAction, hasAiActionsLeft, hitLimit, readBillingState, readStanding, withTenantTx, type DbTransaction } from '@kinote/db';
import { creditVerdict, indexHeld } from '@kinote/core';

const MINUTE_MS = 60_000;

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * An `onRequest` hook (after the auth hook): while the control plane has the
 * workspace suspended for billing, every write answers `workspace_suspended`
 * (423), with `manageUrl` for owners and admins. Reads, and routes marked
 * `whenSuspended: 'allow'`, go through. If the state can't be read the
 * request goes through: billing must never take the product down.
 */
export function refuseWhenSuspended() {
  return async (req: FastifyRequest): Promise<void> => {
    if (READ_METHODS.has(req.method)) return;
    if (req.routeOptions.config?.whenSuspended === 'allow') return;
    await assertNotSuspended(req);
  };
}

/**
 * Refuses with `workspace_suspended` when the request's workspace is suspended for billing. The hook calls it
 * for every write; a route marked `whenSuspended: 'allow'` may call it itself for the writes it does not let through.
 */
export async function assertNotSuspended(req: FastifyRequest): Promise<void> {
  const tenantId = req.actor?.tenantId ?? req.sourceActor?.tenantId;
  if (!tenantId) return;
  let billing: Awaited<ReturnType<typeof readBillingState>>;
  try {
    billing = await withTenantTx(tenantId, (tx) => readBillingState(tx, tenantId));
  } catch (err) {
    req.log.error({ err }, 'billing state unavailable; request allowed');
    return;
  }
  if (billing.state !== 'suspended') return;
  const admin = req.actor?.tenantRole === 'owner' || req.actor?.tenantRole === 'admin';
  throw new AppError('workspace_suspended', undefined, admin && billing.manageUrl ? { manageUrl: billing.manageUrl } : undefined);
}

/** Whether the workspace is suspended for billing (false when the billing state can't be read: billing never takes the product down). */
export async function tenantSuspended(tenantId: string, log?: { error(obj: object, msg: string): void }): Promise<boolean> {
  try {
    return (await withTenantTx(tenantId, (tx) => readBillingState(tx, tenantId))).state === 'suspended';
  } catch (err) {
    log?.error({ err }, 'billing state unavailable; request allowed');
    return false;
  }
}

/** Who a per-person limit counts: the member in this workspace, the source token, the partner, or the session user. */
function whoOf(req: FastifyRequest, per: 'person' | 'tenant'): string {
  if (per === 'tenant') {
    const tenantId = req.actor?.tenantId ?? req.sourceActor?.tenantId;
    if (tenantId) return `tenant:${tenantId}`;
  }
  if (req.actor) return `${req.actor.tenantId}:${req.actor.principalId}`;
  if (req.sourceActor) return `source:${req.sourceActor.sourceId}`;
  if (req.partner) return `partner:${req.partner.partnerId}`;
  if (req.authSession) return `user:${req.authSession.userId}`;
  return `ip:${req.ip}`;
}

/**
 * An `onRequest` hook (it runs after the auth hook) allowing `max` requests per
 * window (a minute by default) per person, or per workspace, counted in the
 * shared Postgres counters. Routes that share a `name` share the count. If the
 * counters can't be read the request goes through: these limits protect cost
 * and load, not accounts (sign-in fails closed instead).
 */
export function requestLimit(name: string, max: number, o: { windowMs?: number; per?: 'person' | 'tenant' } = {}) {
  const windowMs = o.windowMs ?? MINUTE_MS;
  const per = o.per ?? 'person';
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    let verdict: Awaited<ReturnType<typeof hitLimit>>;
    try {
      verdict = await hitLimit(`limit:${name}:${whoOf(req, per)}`, max, windowMs);
    } catch (err) {
      req.log.error({ err }, `rate limit ${name} unavailable; request allowed`);
      return;
    }
    if (!verdict.allowed) {
      reply.header('retry-after', Math.max(1, Math.ceil(verdict.retryAfterMs / 1000)));
      throw new AppError('rate_limited');
    }
  };
}

/**
 * Counts one AI action against the workspace's daily allowance, or refuses
 * with `ai_budget_exhausted` (Retry-After: until midnight UTC). As with the
 * per-minute limits, an unreadable counter lets the action through.
 */
export async function chargeAi(req: FastifyRequest, reply: FastifyReply, tenantId: string, dailyLimit: number): Promise<void> {
  let verdict: Awaited<ReturnType<typeof chargeAiAction>>;
  try {
    verdict = await chargeAiAction(tenantId, dailyLimit);
  } catch (err) {
    req.log.error({ err }, 'AI allowance unavailable; action allowed');
    return;
  }
  if (!verdict.allowed) {
    reply.header('retry-after', Math.max(1, Math.ceil(verdict.retryAfterMs / 1000)));
    throw new AppError('ai_budget_exhausted');
  }
}

/** Whether the workspace has AI actions left today; true when the counter can't be read. */
export async function aiActionsLeftOrUnknown(req: FastifyRequest, tenantId: string, dailyLimit: number): Promise<boolean> {
  try {
    return await hasAiActionsLeft(tenantId, dailyLimit);
  } catch (err) {
    req.log.error({ err }, 'AI allowance unavailable; action allowed');
    return true;
  }
}

/**
 * At most `max` uploads taken at once in this process. An upload waits on disk
 * while it is checked and stored (up to MAX_UPLOAD_BYTES), so this bounds the
 * temporary disk uploads can take to about `max` × MAX_UPLOAD_BYTES. A busy
 * process answers rate_limited with a short Retry-After instead of queuing.
 */
export function uploadSlots(max: number) {
  let inUse = 0;
  return {
    /** Takes a slot; call the returned function once to give it back. */
    take(reply: FastifyReply): () => void {
      if (inUse >= max) {
        reply.header('retry-after', 5);
        throw new AppError('rate_limited', 'Too many uploads are in progress; please try again in a few seconds.');
      }
      inUse++;
      let given = false;
      return () => {
        if (given) return;
        given = true;
        inUse--;
      };
    },
    get inUse() {
      return inUse;
    },
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "1 Dec": a renewal date as the refusal says it (UTC). */
export function renewalDate(d: Date): string {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * An `onRequest` hook for actions people start that spend AI credits (Capture,
 * Ask, moving or placing captured work). Past the grace limit it refuses with
 * `credits_exhausted` (Retry-After: until the period ends), carrying `resetsAt`
 * and, when set, `billingUrl`. Work already accepted is never stopped here. If
 * the standing can't be read the request goes through: billing must never take
 * the product down.
 */
export function requireCredits(billingUrl?: string) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const tenantId = req.actor?.tenantId;
    if (!tenantId) return;
    try {
      await assertCredits(tenantId, { ...(billingUrl ? { billingUrl } : {}), log: req.log });
    } catch (err) {
      if (err instanceof AppError && err.code === 'credits_exhausted' && err.details?.resetsAt) {
        reply.header('retry-after', Math.max(1, Math.ceil((Date.parse(err.details.resetsAt) - Date.now()) / 1000)));
      }
      throw err;
    }
  };
}

/** AI actions an agent may use a day when its `daily_ai_limit` is not set. */
export const DEFAULT_AGENT_DAILY_AI_ACTIONS = 100;

/**
 * Refuses with `credits_exhausted` (resetsAt and, when set, billingUrl in the details) when the workspace has
 * used this month's AI credits past grace. An unreadable standing lets the action through (logged).
 */
export async function assertCredits(
  tenantId: string,
  o: { billingUrl?: string; log?: { error(obj: object, msg: string): void } } = {}
): Promise<void> {
  let verdict: ReturnType<typeof creditVerdict>;
  try {
    const now = new Date();
    verdict = creditVerdict(await withTenantTx(tenantId, (tx) => readStanding(tx, tenantId, now)));
  } catch (err) {
    (o.log ?? { error: (obj: object, msg: string) => console.error(msg, obj) }).error({ err }, 'credit standing unavailable; action allowed');
    return;
  }
  if (verdict.state !== 'exhausted') return;
  throw new AppError(
    'credits_exhausted',
    `This workspace has used this month's AI credits. They renew on ${renewalDate(verdict.resetsAt)}.`,
    { resetsAt: verdict.resetsAt.toISOString(), ...(o.billingUrl ? { billingUrl: o.billingUrl } : {}) }
  );
}

/**
 * Whether the workspace's indexing is paused at its index credit limit, read
 * inside `tx` behind a savepoint so an unreadable standing (false: fail open)
 * cannot abort the caller's transaction.
 */
export async function indexingPausedIn(tx: DbTransaction, tenantId: string, now: Date = new Date()): Promise<boolean> {
  try {
    return await tx.transaction(async (sp) => indexHeld(await readStanding(sp, tenantId, now)));
  } catch (err) {
    console.error('[api] usage standing unavailable; indexing shown as running:', err instanceof Error ? err.message : err);
    return false;
  }
}
