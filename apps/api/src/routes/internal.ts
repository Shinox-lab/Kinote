import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { BlockList, isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  addTopup,
  emailTokens,
  getDb,
  pendingModelJobs,
  queueModelRebuild,
  readModelSettings,
  writeModelSettings,
  memberships,
  partnerAccounts,
  partners,
  readBillingState,
  readTenantDefaults,
  tenantDefaults,
  readStanding,
  releaseHeldIndexJobs,
  tenantBilling,
  rowsOf,
  tenantLimits,
  tenants,
  users,
  withTenantTx,
  writeAuditEvent,
  type DbTransaction,
} from '@kinote/db';
import {
  AppError,
  BillingStateBodySchema,
  BootstrapRequestSchema,
  ModelSettingsInputSchema,
  type ModelSettingsReply,
  PageQuerySchema,
  PARTNER_KEY,
  PartnerCredentialRequestSchema,
  type PartnerCredential,
  PutDefaultsRequestSchema,
  PutLimitsRequestSchema,
  TopupInputSchema,
  UsageQuerySchema,
  type InternalTenant,
  type InternalTenantDetail,
  type TenantUsage,
} from '@kinote/contracts';
import { countSeats, creditVerdict, indexHeld, type ModelProviders } from '@kinote/core';
import { createEmailToken } from '../auth/emailTokens.js';
import { credentialsOf, issueCredentialFor, revokeCredentialOf, type Credential } from '../partner/credentials.js';
import { createTenantWithInbox } from './foundations.js';

// The control-plane API: Kinote-SaaS sets limits, adds top-ups and reads usage
// here. Mounted only when CONTROL_PLANE_TOKENS is set; every route checks the
// bearer token itself (the routes are `public` to the session auth). Calls
// across tenants go through the SECURITY DEFINER cp_list_tenants; calls for one
// tenant run in its own transaction, so RLS still applies. Reference:
// docs/control-plane-api.md.

/** Audit rows from the control plane: a system actor with this id and `by: 'control_plane'`. */
const CONTROL_PLANE_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

/** The api package's version (what /internal/v1/info and the MCP server report without KINOTE_VERSION). */
export function kinoteVersion(): string {
  try {
    return (createRequire(import.meta.url)('../../package.json') as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/** An onRequest hook accepting `Authorization: Bearer <one of tokens>`, compared by SHA-256 in constant time. */
function bearerCheck(tokens: string[]) {
  const hashes = tokens.map(sha256);
  return async (req: FastifyRequest): Promise<void> => {
    const header = req.headers.authorization ?? '';
    const match = /^Bearer (.+)$/.exec(header);
    if (!match) throw new AppError('unauthenticated');
    const presented = sha256(match[1]!);
    let ok = false;
    for (const hash of hashes) ok = timingSafeEqual(hash, presented) || ok;
    if (!ok) throw new AppError('unauthenticated');
  };
}

/**
 * The caller's address for the allowlist: the address that connected, or with
 * `hops` proxies in front, the entry that many places from the right of
 * X-Forwarded-For (the leftmost one when the header is shorter). Not `req.ip`:
 * TRUST_PROXY counts the public routes' proxies, but nothing proxies
 * /internal/ on the shared deployment, so trusting the header there would let
 * any direct caller name an allowed address.
 */
function callerAddress(req: FastifyRequest, hops: number): string {
  const peer = req.socket.remoteAddress ?? '';
  if (hops === 0) return peer;
  const header = req.headers['x-forwarded-for'];
  const forwarded = (Array.isArray(header) ? header.join(',') : header ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .reverse();
  const chain = [peer, ...forwarded];
  return chain[Math.min(hops, chain.length - 1)]!;
}

/**
 * An onRequest hook refusing (403) any caller address outside `allowed`
 * (addresses and CIDRs; see callerAddress). Runs before the token check, so a
 * caller from elsewhere learns nothing about the token.
 */
function allowlistCheck(allowed: string[], hops: number) {
  const list = new BlockList();
  for (const entry of allowed) {
    const [address, prefix] = entry.split('/') as [string, string | undefined];
    const type = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(prefix), type);
  }
  return async (req: FastifyRequest): Promise<void> => {
    const caller = callerAddress(req, hops);
    const ip = caller.startsWith('::ffff:') && isIP(caller.slice(7)) === 4 ? caller.slice(7) : caller;
    const family = isIP(ip);
    if (family === 0 || !list.check(ip, family === 6 ? 'ipv6' : 'ipv4')) throw new AppError('forbidden');
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const notFound = () => new AppError('tenant_not_found');

async function tenantRow(tx: DbTransaction, id: string) {
  const [row] = await tx.select().from(tenants).where(eq(tenants.id, id));
  return row ?? null;
}

async function partnerKey(tx: DbTransaction, tenantId: string): Promise<string | null> {
  const [row] = await tx
    .select({ key: partners.key })
    .from(partnerAccounts)
    .innerJoin(partners, eq(partners.id, partnerAccounts.partnerId))
    .where(eq(partnerAccounts.workspaceId, tenantId));
  return row?.key ?? null;
}

/** The first owner's address; a partner's service user is nobody to write to. */
async function ownerEmail(tx: DbTransaction, tenantId: string): Promise<string | null> {
  const [row] = await tx
    .select({ email: users.email })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.tenantId, tenantId), eq(memberships.role, 'owner'), sql`NOT (${users.email} LIKE '%@partners.invalid' AND ${users.passwordHash} = '!')`))
    .orderBy(memberships.createdAt, memberships.userId)
    .limit(1);
  return row?.email ?? null;
}

/** One tenant's usage in the period containing `at`; the same numbers for /tenants/:id and /usage. */
async function usageOf(tx: DbTransaction, tenantId: string, at: Date): Promise<TenantUsage> {
  const standing = await readStanding(tx, tenantId, at);
  const verdict = creditVerdict(standing);
  return {
    period: standing.period.key,
    periodEnd: standing.period.end.toISOString(),
    creditsUsed: standing.creditsUsedMilli / 1000,
    indexCreditsUsed: standing.indexCreditsUsedMilli / 1000,
    creditsTopup: standing.creditsTopup,
    storageBytes: standing.storageBytes,
    seats: await countSeats(tx, tenantId, new Date()),
    state: verdict.state,
    indexHeld: indexHeld(standing),
  };
}

async function detailOf(tx: DbTransaction, id: string): Promise<InternalTenantDetail> {
  const tenant = await tenantRow(tx, id);
  if (!tenant) throw notFound();
  const standing = await readStanding(tx, id, new Date());
  const usage = await usageOf(tx, id, new Date());
  return {
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    plan: tenant.plan,
    createdAt: tenant.createdAt.toISOString(),
    deletedAt: tenant.deletedAt?.toISOString() ?? null,
    ownerEmail: await ownerEmail(tx, id),
    seats: usage.seats,
    billingState: await readBillingState(tx, id),
    partner: await partnerKey(tx, id),
    limits: standing.limits,
    usage,
  };
}

/** A tenant id from the path; anything that is not a UUID is simply not found. */
function tenantIdOf(req: FastifyRequest): string {
  const id = String((req.params as { id?: unknown }).id ?? '').toLowerCase();
  if (!UUID.test(id)) throw notFound();
  return id;
}

type CpTenantRow = {
  id: string;
  slug: string;
  name: string;
  plan: string;
  created_at: Date | string;
  deleted_at: Date | string | null;
  owner_email: string | null;
  seats: number;
  billing_state: 'ok' | 'past_due' | 'suspended';
  manage_url: string | null;
  partner: string | null;
};

async function listTenants(after: string | undefined, limit: number): Promise<CpTenantRow[]> {
  const result = await getDb().execute(sql`SELECT * FROM public.cp_list_tenants(${after ?? null}::uuid, ${limit})`);
  return rowsOf<CpTenantRow>(result);
}

const iso = (v: Date | string) => new Date(v).toISOString();

export interface InternalRouteOptions {
  /** Closes a workspace's live editing sessions (after it is suspended, so they reconnect read-only). */
  revokeTenant?: (tenantId: string) => Promise<void>;
  /** CONTROL_PLANE_ALLOWED_IPS; empty or unset: any address. */
  allowedIps?: string[];
  /** CONTROL_PLANE_TRUST_PROXY: proxies in front of /internal/ for the allowlist; default 0 (the address that connected). */
  trustProxy?: number;
  /** Reported as kinoteVersion by /info; default the api package's version. */
  kinoteVersion?: string;
  /** PUBLIC_URL, for the setup link POST /bootstrap answers. */
  publicUrl?: string;
  /** KINOTE_DEPLOY_ID, echoed by /info as deployId. */
  deployId?: string;
  /** The deployment's model settings and providers. Without them there is no model-settings API (feature off). */
  models?: ModelProviders;
}

/** A workspace slug from its name: lowercase letters, digits and dashes; "workspace" when nothing is left. */
export function slugFrom(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slug.length > 0 ? slug : 'workspace';
}

/**
 * The first owner of a new dedicated instance: their user (no usable password
 * yet), their workspace and a 72-hour setup link. Again for the same person
 * while they have not set a password: the same user and workspace, a new link
 * (older ones stop working). Refused once anyone can sign in, or for another
 * email while someone else exists.
 */
async function bootstrapOwner(email: string, workspaceName: string, publicUrl: string) {
  const userId = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('internal-bootstrap'))`);
    const [blocked] = rowsOf<{ blocked: boolean }>(
      await tx.execute(
        sql`SELECT EXISTS (SELECT 1 FROM users WHERE password_hash LIKE '$argon2%' OR email <> ${email}) AS blocked`
      )
    );
    if (blocked?.blocked) throw new AppError('already_set_up');
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (existing) return existing.id;
    const [created] = await tx
      .insert(users)
      .values({ email, name: email.split('@')[0] || email, passwordHash: '!' })
      .returning({ id: users.id });
    return created!.id;
  });

  const owned = rowsOf<{ tenant_id: string }>(
    await getDb().execute(sql`SELECT tenant_id FROM my_tenants(${userId}::uuid) WHERE role = 'owner' ORDER BY tenant_id LIMIT 1`)
  );
  let tenantId = owned[0]?.tenant_id;
  for (let attempt = 0; !tenantId; attempt++) {
    const slug = attempt === 0 ? slugFrom(workspaceName) : `${slugFrom(workspaceName).slice(0, 35)}-${randomBytes(2).toString('hex')}`;
    try {
      tenantId = (await createTenantWithInbox(userId, { name: workspaceName, slug })).tenant.id;
    } catch (err) {
      if (!(err instanceof AppError && err.code === 'slug_taken') || attempt >= 4) throw err;
    }
  }

  await getDb()
    .update(emailTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, 'setup'), isNull(emailTokens.usedAt)));
  const token = await createEmailToken(userId, 'setup');
  return { userId, tenantId, setupUrl: `${publicUrl.replace(/\/+$/, '')}/reset-password/${token}` };
}

const invalidSettings = (field: string, message: string) => new AppError('invalid_model_settings', message, { field });

/** A workspace's answer model is only usable when Ask has a model to choose (ASK_PROVIDER=openai). */
function assertAskModelUsable(askModel: string | null | undefined, models: ModelProviders | undefined): void {
  if (askModel == null || !models) return;
  if (models.cache.current().providers.ask === 'deterministic') {
    throw invalidSettings('askModel', 'ASK_PROVIDER is deterministic: there is no model to choose. Set ASK_PROVIDER=openai in Kinote first.');
  }
}

/** The fields of a model-settings body that name a model, and the provider each needs. */
const MODEL_FIELDS = [
  ['askModel', 'ask', 'ASK_PROVIDER'],
  ['routerModel', 'router', 'ROUTER_PROVIDER'],
  ['embeddingModel', 'embedding', 'EMBEDDING_PROVIDER'],
] as const;

/** GET/PUT /internal/v1/model-settings (feature `model_settings`). */
function registerModelSettingsRoutes(app: FastifyInstance, opts: object, models: ModelProviders): void {
  const reply = async (queued?: { reindex: number; placement: number }): Promise<ModelSettingsReply> => {
    const db = getDb();
    const stored = (await readModelSettings(db)) ?? { askModel: null, routerModel: null, embeddingModel: null, creditRates: null };
    return {
      stored,
      effective: models.cache.current(),
      reindex: { pendingJobs: await pendingModelJobs(db) },
      ...(queued ? { queued } : {}),
    };
  };

  app.get('/internal/v1/model-settings', opts, async () => reply());

  app.put('/internal/v1/model-settings', opts, async (req) => {
    const parsed = ModelSettingsInputSchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const field = String(issue.path[0] ?? 'body');
      throw invalidSettings(field, `${issue.path.join('.') || 'body'}: ${issue.message}`);
    }
    const body = parsed.data;
    const before = await models.cache.refresh();
    for (const [field, role, env] of MODEL_FIELDS) {
      if (body[field] !== null && before.providers[role] === 'deterministic') {
        throw invalidSettings(field, `${env} is deterministic: there is no model to choose. Set ${env}=openai in Kinote first.`);
      }
    }
    const embeddingChanged = body.embeddingModel !== null && body.embeddingModel !== before.embeddingModel;
    if (embeddingChanged) {
      try {
        await models.probeEmbedding(body.embeddingModel!);
      } catch (err) {
        throw invalidSettings('embeddingModel', `The embedding model did not work: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const after = models.cache.effectiveFor(body);
    const routerChanged = after.routerModel !== before.routerModel;
    const reindexNeeded = after.embeddingModel !== before.embeddingModel;
    // The row and the jobs commit together: a failure stores nothing, so a retry of the same body queues the work.
    // A re-index queues each document's placement jobs itself, so a separate placement pass is for the router alone.
    const queued = await getDb().transaction(async (tx) => {
      await writeModelSettings(tx, body);
      const placement = routerChanged && !reindexNeeded;
      if ((!reindexNeeded && !placement) || after.embeddingModel === null) return { reindex: 0, placement: 0 };
      return queueModelRebuild(tx, { embeddingModel: after.embeddingModel, reindex: reindexNeeded, placement });
    });
    await models.cache.refresh();
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    // Deployment-wide, so no workspace audit row: the control plane audits who changed it.
    if (changed) req.log.info({ event: 'model_settings.updated', before, after, queued }, 'model settings updated by the control plane');
    return reply(queued);
  });
}

/** The partners' API credentials (feature `partner_credentials`): the control plane makes, lists and revokes them. */
function registerPartnerCredentialRoutes(app: FastifyInstance, opts: object): void {
  const keyOf = (req: FastifyRequest): string => {
    const { key } = req.params as { key: string };
    if (!PARTNER_KEY.test(key)) throw new AppError('validation_failed', 'A partner key is 2 to 40 lowercase letters, digits or dashes.');
    return key;
  };
  const shown = (c: Credential): PartnerCredential => ({
    id: c.id,
    prefix: c.prefix,
    createdAt: c.createdAt.toISOString(),
    lastUsedAt: c.lastUsedAt?.toISOString() ?? null,
    revokedAt: c.revokedAt?.toISOString() ?? null,
  });

  app.get('/internal/v1/partners/:key/credentials', opts, async (req) => ({ credentials: (await credentialsOf(keyOf(req))).map(shown) }));

  app.post('/internal/v1/partners/:key/credentials', opts, async (req, reply) => {
    const key = keyOf(req);
    const { name } = PartnerCredentialRequestSchema.parse(req.body);
    const { credential, token } = await issueCredentialFor(key, name);
    return reply.status(201).header('cache-control', 'no-store').send({ credential: shown(credential), token });
  });

  app.delete('/internal/v1/partners/:key/credentials/:id', opts, async (req) => {
    const key = keyOf(req);
    const id = (req.params as { id: string }).id.toLowerCase();
    if (!UUID.test(id)) throw new AppError('not_found', 'This partner has no such credential.');
    return shown(await revokeCredentialOf(key, id));
  });
}

export function registerInternalRoutes(app: FastifyInstance, tokens: string[], o: InternalRouteOptions = {}): void {
  if (tokens.length === 0) {
    // Off: the paths do not exist (the session auth would otherwise answer 401).
    app.all('/internal/*', { config: { auth: 'public' } }, async (_req, reply: FastifyReply) => reply.callNotFound());
    return;
  }
  const allowed = o.allowedIps ?? [];
  const onRequest = allowed.length > 0 ? [allowlistCheck(allowed, o.trustProxy ?? 0), bearerCheck(tokens)] : [bearerCheck(tokens)];
  const opts = { config: { auth: 'public' as const }, onRequest };

  app.get('/internal/v1/info', opts, async () => ({
    kinoteVersion: o.kinoteVersion ?? kinoteVersion(),
    ...(o.deployId ? { deployId: o.deployId } : {}),
    apiVersion: 1 as const,
    features: ['limits', 'usage', 'topups', 'billing_state', 'default_limits', 'partner_credentials', ...(o.models ? ['model_settings'] : [])],
  }));

  app.post('/internal/v1/bootstrap', opts, async (req, reply) => {
    const body = BootstrapRequestSchema.parse(req.body);
    if (!o.publicUrl) throw new AppError('internal_error', 'PUBLIC_URL is not set on this Kinote.');
    return reply.status(201).send(await bootstrapOwner(body.email, body.workspaceName, o.publicUrl));
  });

  if (o.models) registerModelSettingsRoutes(app, opts, o.models);
  registerPartnerCredentialRoutes(app, opts);

  app.get('/internal/v1/defaults', opts, async () => ({ defaults: await readTenantDefaults(getDb()) }));

  app.put('/internal/v1/defaults', opts, async (req) => {
    // A missing body is a mistake, not "no defaults": that takes an explicit JSON null.
    if (req.body === undefined) throw new AppError('validation_failed', 'The body must be the defaults, or null to remove them.');
    const body = PutDefaultsRequestSchema.parse(req.body);
    assertAskModelUsable(body?.askModel, o.models);
    const db = getDb();
    if (body === null) {
      await db.delete(tenantDefaults).where(eq(tenantDefaults.id, true));
    } else {
      const values = {
        plan: body.plan,
        seats: body.seats,
        storageBytes: body.storageBytes,
        creditsPerMonth: body.creditsPerMonth,
        indexCreditsPerMonth: body.indexCreditsPerMonth,
        gracePercent: body.gracePercent ?? 10,
        maxFreePerOwner: body.maxFreePerOwner,
        askModel: body.askModel ?? null,
        creditMultiplier: body.creditMultiplier ?? 1,
        updatedAt: new Date(),
      };
      await db.insert(tenantDefaults).values({ id: true, ...values }).onConflictDoUpdate({ target: tenantDefaults.id, set: values });
    }
    return { defaults: await readTenantDefaults(db) };
  });

  app.get('/internal/v1/tenants', opts, async (req) => {
    const { after, limit } = PageQuerySchema.parse(req.query);
    const rows = await listTenants(after, limit);
    const page: InternalTenant[] = rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      plan: r.plan,
      createdAt: iso(r.created_at),
      deletedAt: r.deleted_at === null ? null : iso(r.deleted_at),
      ownerEmail: r.owner_email,
      seats: Number(r.seats),
      billingState: { state: r.billing_state, manageUrl: r.manage_url },
      partner: r.partner,
    }));
    return { tenants: page, next: rows.length === limit ? rows.at(-1)!.id : null };
  });

  app.get('/internal/v1/tenants/:id', opts, async (req) => {
    const id = tenantIdOf(req);
    return withTenantTx(id, (tx) => detailOf(tx, id));
  });

  app.put('/internal/v1/tenants/:id/limits', opts, async (req) => {
    const id = tenantIdOf(req);
    // A missing body is a mistake, not "remove every limit": that takes an explicit JSON null.
    if (req.body === undefined) throw new AppError('validation_failed', 'The body must be the limits, or null to remove them.');
    const body = PutLimitsRequestSchema.parse(req.body);
    assertAskModelUsable(body?.askModel, o.models);
    return withTenantTx(id, async (tx) => {
      const tenant = await tenantRow(tx, id);
      if (!tenant || tenant.deletedAt) throw notFound();
      const now = new Date();
      if (body === null) {
        await tx.delete(tenantLimits).where(eq(tenantLimits.tenantId, id));
      } else {
        const values = {
          seats: body.seats,
          storageBytes: body.storageBytes,
          creditsPerMonth: body.creditsPerMonth,
          indexCreditsPerMonth: body.indexCreditsPerMonth,
          gracePercent: body.gracePercent ?? 10,
          periodAnchorDay: body.periodAnchorDay ?? 1,
          askModel: body.askModel ?? null,
          creditMultiplier: body.creditMultiplier ?? 1,
          updatedAt: now,
          updatedBy: 'control_plane',
        };
        await tx
          .insert(tenantLimits)
          .values({ tenantId: id, ...values })
          .onConflictDoUpdate({ target: tenantLimits.tenantId, set: values });
      }
      // A demo workspace keeps its marker (tenants.demo_seeded_at) whatever plan is pushed.
      const plan = body?.plan ?? 'standard';
      await tx.update(tenants).set({ plan }).where(and(eq(tenants.id, id), isNull(tenants.deletedAt)));
      // Raised or removed limits let held indexing run now; jobs still over the limit are held again.
      await releaseHeldIndexJobs(tx, id, now);
      await writeAuditEvent(tx, {
        tenantId: id,
        type: 'limits.updated',
        actorType: 'system',
        actorId: CONTROL_PLANE_ACTOR_ID,
        subjectType: 'tenant',
        subjectId: id,
        payload: { by: 'control_plane', plan, limits: body === null ? null : { ...body, plan: undefined } },
      });
      return detailOf(tx, id);
    });
  });

  app.put('/internal/v1/tenants/:id/billing-state', opts, async (req) => {
    const id = tenantIdOf(req);
    if (req.body === undefined) throw new AppError('validation_failed', 'The body must be the billing state.');
    const body = BillingStateBodySchema.parse(req.body);
    const { detail, from } = await withTenantTx(id, async (tx) => {
      const tenant = await tenantRow(tx, id);
      if (!tenant || tenant.deletedAt) throw notFound();
      const before = await readBillingState(tx, id);
      const now = new Date();
      if (before.state !== body.state || before.manageUrl !== body.manageUrl) {
        const values = { state: body.state, manageUrl: body.manageUrl, updatedAt: now };
        await tx.insert(tenantBilling).values({ tenantId: id, ...values }).onConflictDoUpdate({ target: tenantBilling.tenantId, set: values });
        // Lifting a suspension lets held indexing run now (jobs still over an index limit are held again).
        if (before.state === 'suspended' && body.state !== 'suspended') await releaseHeldIndexJobs(tx, id, now);
        await writeAuditEvent(tx, {
          tenantId: id,
          type: 'billing.state_updated',
          actorType: 'system',
          actorId: CONTROL_PLANE_ACTOR_ID,
          subjectType: 'tenant',
          subjectId: id,
          payload: { by: 'control_plane', state: body.state, manageUrl: body.manageUrl },
        });
      }
      return { detail: await detailOf(tx, id), from: before.state };
    });
    // After commit: live editors reconnect and find the workspace read-only. Best effort.
    if (body.state === 'suspended' && from !== 'suspended' && o.revokeTenant) {
      try {
        await o.revokeTenant(id);
      } catch (err) {
        req.log.error({ err }, 'collab revoke after suspension failed');
      }
    }
    return detail;
  });

  app.post('/internal/v1/tenants/:id/topups', opts, async (req, reply) => {
    const id = tenantIdOf(req);
    const { credits, idempotencyKey } = TopupInputSchema.parse(req.body);
    return withTenantTx(id, async (tx) => {
      const tenant = await tenantRow(tx, id);
      if (!tenant || tenant.deletedAt) throw notFound();
      const result = await addTopup(tx, id, credits, idempotencyKey, new Date());
      if (result.created) {
        await writeAuditEvent(tx, {
          tenantId: id,
          type: 'credits.topup',
          actorType: 'system',
          actorId: CONTROL_PLANE_ACTOR_ID,
          subjectType: 'tenant',
          subjectId: id,
          payload: { by: 'control_plane', credits, idempotencyKey, period: result.periodKey },
        });
      }
      return reply.status(result.created ? 201 : 200).send(await detailOf(tx, id));
    });
  });

  app.get('/internal/v1/usage', opts, async (req) => {
    const { after, limit, period } = UsageQuerySchema.parse(req.query);
    const at = period ? new Date(`${period}T00:00:00Z`) : new Date();
    const rows = await listTenants(after, limit);
    const usage = [];
    for (const r of rows) {
      usage.push({ tenantId: r.id, ...(await withTenantTx(r.id, (tx) => usageOf(tx, r.id, at))) });
    }
    return { usage, next: rows.length === limit ? rows.at(-1)!.id : null };
  });
}
