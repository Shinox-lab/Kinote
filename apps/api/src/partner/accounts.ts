import { randomBytes } from 'node:crypto';
import { and, asc, count, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  agentTokens,
  getDb,
  KEEP_CLOSED_DAYS,
  partnerAccounts,
  partners,
  spaces,
  tenants,
  withTenantTx,
  writeAuditEvent,
  type DbTransaction,
  type PartnerFolders,
} from '@kinote/db';
import { AppError, PartnerExternalIdSchema, OpenAccountSchema, type IssueAgentTokenResponse, type PartnerAccount } from '@kinote/contracts';
import type { Actor } from '@kinote/core';
import type { PartnerAuth } from '../auth/actor.js';
import { createAgent, issueAgentToken, revokeAgentToken } from '../routes/agents.js';
import { createSpace, insertTenantWithInbox, upsertSpaceGrant } from '../routes/foundations.js';
import { slugFrom } from '../routes/internal.js';
import { createPage } from '../routes/pages.js';
import { endAccountSessions } from './people.js';
import { currentTemplate, FOLDERS, suggestedTopics } from './templates.js';

export type Partner = PartnerAuth;
export interface AccountOptions {
  /** The public address of this Kinote; `mcp_url` is made from it. */
  publicUrl: string | undefined;
}
export type AccountRow = typeof partnerAccounts.$inferSelect;

const DAY_MS = 86_400_000;
/** Keys of one account that work at the same time, at most. */
const MAX_LIVE_KEYS = 5;
/** How long after someone stops typing a client's page is saved: short, so the partner's own screens soon show it. */
const SAVED_AFTER_SECONDS = 20;
/** Read and edit, never capture; the longest life a key can have. */
const KEY = { name: 'Booking bot', scopes: ['read', 'edit'], expires_in_days: 365 };

function mcpUrl(o: AccountOptions): string {
  if (!o.publicUrl) throw new AppError('internal_error');
  return `${o.publicUrl.replace(/\/+$/, '')}/mcp`;
}

/** A workspace address nobody else has: the name's Latin letters and digits, if any, and a random end. */
const freshSlug = (name: string) => `${slugFrom(name).slice(0, 35).replace(/-+$/, '')}-${randomBytes(3).toString('hex')}`;

/** What this module does inside a workspace, it does as the partner's service user, its owner. */
export const ownerOf = (p: Partner, workspaceId: string): Actor => ({
  tenantId: workspaceId,
  principalType: 'user',
  principalId: p.serviceUserId,
  tenantRole: 'owner',
});

/** The account as the partner API shows it. `issued` is a key made in this very call: the only time its secret is shown. */
async function viewAccount(
  tx: DbTransaction,
  row: AccountRow,
  o: AccountOptions,
  issued: IssueAgentTokenResponse | null
): Promise<PartnerAccount> {
  return withTenantTx(
    row.workspaceId,
    async () => {
      const named = await tx
        .select({ id: spaces.id, name: spaces.name })
        .from(spaces)
        .where(inArray(spaces.id, [row.spaceId, row.websiteSpaceId]));
      const keys = await tx
        .select()
        .from(agentTokens)
        .where(and(eq(agentTokens.tenantId, row.workspaceId), eq(agentTokens.agentId, row.agentId)))
        .orderBy(asc(agentTokens.createdAt), asc(agentTokens.id));
      return {
        external_id: row.externalId,
        account_id: row.workspaceId,
        state: row.closedAt ? 'closed' : row.suspendedAt ? 'suspended' : 'ready',
        content_kept_until: row.closedAt && new Date(row.closedAt.getTime() + KEEP_CLOSED_DAYS * DAY_MS).toISOString(),
        mcp_url: mcpUrl(o),
        space: named.find((s) => s.id === row.spaceId)!,
        website_space: named.find((s) => s.id === row.websiteSpaceId)!,
        folders: row.folders,
        template: {
          key: row.templateKey,
          version: row.templateVersion,
          suggested_topics: suggestedTopics(row.templateKey, row.templateVersion),
        },
        keys: keys.map((k) => ({
          id: k.id,
          prefix: k.tokenPrefix,
          created_at: k.createdAt.toISOString(),
          expires_at: k.expiresAt?.toISOString() ?? null,
          revoked_at: k.revokedAt?.toISOString() ?? null,
          last_used_at: k.lastUsedAt?.toISOString() ?? null,
        })),
        key: issued ? { id: issued.info.id, secret: issued.token, expires_at: issued.info.expiresAt! } : null,
      };
    },
    tx
  );
}

/** This partner's account; another partner's, or none, is the same `not_found`. */
export async function findAccount(tx: DbTransaction, p: Partner, externalId: string, lock = false): Promise<AccountRow> {
  const parsed = PartnerExternalIdSchema.safeParse(externalId);
  if (!parsed.success) throw new AppError('not_found');
  const query = tx
    .select()
    .from(partnerAccounts)
    .where(and(eq(partnerAccounts.partnerId, p.partnerId), eq(partnerAccounts.externalId, parsed.data)));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new AppError('not_found');
  return row;
}

/**
 * Opens a client's account: workspace, space, bot, folders and first key, all in one transaction, so a failure
 * leaves nothing. An `external_id` that already has an account gets that account back, unchanged and without a key.
 */
export async function openAccount(p: Partner, input: unknown, o: AccountOptions): Promise<{ created: boolean; account: PartnerAccount }> {
  const body = OpenAccountSchema.parse(input);
  const template = currentTemplate(body.template);
  if (!template) throw new AppError('invalid_template');
  mcpUrl(o);

  return getDb().transaction(async (tx) => {
    // Two calls for one client: the second waits here, then finds the first one's account.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`partner:${p.partnerId}:${body.external_id}`}, 0))`);
    const [existing] = await tx
      .select()
      .from(partnerAccounts)
      .where(and(eq(partnerAccounts.partnerId, p.partnerId), eq(partnerAccounts.externalId, body.external_id)));
    if (existing?.closedAt) throw new AppError('account_closed');
    if (existing) return { created: false, account: await viewAccount(tx, existing, o, null) };

    // Calls for different clients count the allowance one at a time.
    const [partner] = await tx.select().from(partners).where(eq(partners.id, p.partnerId)).for('no key update');
    const [open] = await tx
      .select({ n: count() })
      .from(partnerAccounts)
      .where(and(eq(partnerAccounts.partnerId, p.partnerId), isNull(partnerAccounts.closedAt)));
    if (open!.n >= partner!.maxAccounts) throw new AppError('limit_reached');

    const slug = freshSlug(body.name);
    const { tenant, inboxSpace } = await insertTenantWithInbox(tx, p.serviceUserId, { name: body.name, slug }, { skipFreeLimit: true });
    const actor = ownerOf(p, tenant.id);
    // Space names are unique in a workspace, and the client's own name comes first.
    if (body.name === inboxSpace.name) {
      await tx.update(spaces).set({ name: `${inboxSpace.name} (private)` }).where(eq(spaces.id, inboxSpace.id));
    }
    const makeSpace = (name: string, slug: string) => createSpace(actor, { name, slug, review_required: false, quiet_seconds: SAVED_AFTER_SECONDS }, tx);
    const besideClient = (name: string) => (body.name.toLowerCase() === name.toLowerCase() ? `${name} pages` : name);
    const space = await makeSpace(body.name, 'knowledge');
    // The website's pages: the client's people may read them, only the key may change them.
    const website = await makeSpace(besideClient('Website'), 'website');
    // What the client's people keep to themselves: the key gets no role in it below.
    const internal = await makeSpace(besideClient('Internal'), 'internal');
    const agent = await createAgent(actor, { name: KEY.name }, tx);
    for (const s of [space, website]) await upsertSpaceGrant(actor, s.id, { principal_type: 'agent', principal_id: agent.id, role: 'editor' }, tx);
    const folders = {} as PartnerFolders;
    for (const f of FOLDERS) {
      const page = await createPage(actor, { space_id: f.key === 'website' ? website.id : space.id, parent_id: f.under && folders[f.under], title: f.title, slug: f.slug }, tx);
      folders[f.key] = page.id;
    }
    const issued = await issueAgentToken(actor, agent.id, KEY, tx);
    const [row] = await tx
      .insert(partnerAccounts)
      .values({
        partnerId: p.partnerId,
        externalId: body.external_id,
        workspaceId: tenant.id,
        spaceId: space.id,
        websiteSpaceId: website.id,
        internalSpaceId: internal.id,
        agentId: agent.id,
        folders,
        templateKey: template.key,
        templateVersion: template.version,
      })
      .returning();
    return { created: true, account: await viewAccount(tx, row!, o, issued) };
  });
}

export async function readAccount(p: Partner, externalId: string, o: AccountOptions): Promise<PartnerAccount> {
  return getDb().transaction(async (tx) => viewAccount(tx, await findAccount(tx, p, externalId), o, null));
}

/** Changes to one account run one at a time: `fn` holds its row. */
export function changeAccount<T>(p: Partner, externalId: string, fn: (tx: DbTransaction, row: AccountRow) => Promise<T>): Promise<T> {
  return getDb().transaction(async (tx) => fn(tx, await findAccount(tx, p, externalId, true)));
}

/** A new key; the others keep working. Allowed while suspended: it works once the account is resumed. */
export async function issueKey(p: Partner, externalId: string, o: AccountOptions): Promise<PartnerAccount> {
  return changeAccount(p, externalId, async (tx, row) => {
    if (row.closedAt) throw new AppError('account_closed');
    const live = await withTenantTx(
      row.workspaceId,
      () =>
        tx
          .select({ id: agentTokens.id })
          .from(agentTokens)
          .where(
            and(
              eq(agentTokens.tenantId, row.workspaceId),
              eq(agentTokens.agentId, row.agentId),
              isNull(agentTokens.revokedAt),
              or(isNull(agentTokens.expiresAt), gt(agentTokens.expiresAt, new Date()))
            )
          ),
      tx
    );
    if (live.length >= MAX_LIVE_KEYS) throw new AppError('limit_reached');
    const issued = await issueAgentToken(ownerOf(p, row.workspaceId), row.agentId, KEY, tx);
    return viewAccount(tx, row, o, issued);
  });
}

/** Stops a key at once. Doing it again changes nothing. */
export async function revokeKey(p: Partner, externalId: string, keyId: string, o: AccountOptions): Promise<PartnerAccount> {
  return changeAccount(p, externalId, async (tx, row) => {
    try {
      await revokeAgentToken(ownerOf(p, row.workspaceId), row.agentId, keyId, tx);
    } catch (err) {
      if (err instanceof AppError && err.code === 'agent_not_found') throw new AppError('not_found');
      throw err;
    }
    return viewAccount(tx, row, o, null);
  });
}

/** Marks the account suspended, or takes the mark off. Every bot call and sign-in link is refused while it is on, and the people signed in are signed out. */
async function setSuspended(p: Partner, externalId: string, on: boolean, o: AccountOptions): Promise<PartnerAccount> {
  return changeAccount(p, externalId, async (tx, row) => {
    if (row.closedAt) throw new AppError('account_closed');
    if (on === (row.suspendedAt !== null)) return viewAccount(tx, row, o, null);
    const [changed] = await tx
      .update(partnerAccounts)
      .set({ suspendedAt: on ? new Date() : null })
      .where(eq(partnerAccounts.id, row.id))
      .returning();
    if (on) await endAccountSessions(tx, row);
    return viewAccount(tx, changed!, o, null);
  });
}
export const suspendAccount = (p: Partner, externalId: string, o: AccountOptions) => setSuspended(p, externalId, true, o);
export const resumeAccount = (p: Partner, externalId: string, o: AccountOptions) => setSuspended(p, externalId, false, o);

/**
 * Closes the account: its keys and its people's sessions stop at once and the workspace is hidden, as deleting one does. The content stays
 * for KEEP_CLOSED_DAYS (`restoreAccount` brings it back), then the worker erases it. Closing again changes nothing.
 */
export async function closeAccount(p: Partner, externalId: string, o: AccountOptions): Promise<PartnerAccount> {
  return changeAccount(p, externalId, async (tx, row) => {
    if (row.closedAt) return viewAccount(tx, row, o, null);
    const now = new Date();
    await withTenantTx(
      row.workspaceId,
      async () => {
        await tx
          .update(agentTokens)
          .set({ revokedAt: now })
          .where(and(eq(agentTokens.tenantId, row.workspaceId), isNull(agentTokens.revokedAt)));
        const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, row.workspaceId)).for('update');
        if (!tenant!.deletedAt) {
          await tx.update(tenants).set({ deletedAt: now, slug: `deleted-${row.workspaceId}` }).where(eq(tenants.id, row.workspaceId));
          await writeAuditEvent(tx, {
            tenantId: row.workspaceId,
            type: 'tenant.deleted',
            actorType: 'user',
            actorId: p.serviceUserId,
            subjectType: 'tenant',
            subjectId: row.workspaceId,
            payload: { slug: tenant!.slug, name: tenant!.name },
          });
        }
      },
      tx
    );
    await endAccountSessions(tx, row);
    const [closed] = await tx.update(partnerAccounts).set({ closedAt: now }).where(eq(partnerAccounts.id, row.id)).returning();
    return viewAccount(tx, closed!, o, null);
  });
}

/** Undoes a close within the days its content is kept (a server command, never an API call). Its old keys stay revoked. */
export async function reopenAccount(tx: DbTransaction, partnerId: string, externalId: string): Promise<{ workspaceId: string }> {
  const [row] = await tx
    .select()
    .from(partnerAccounts)
    .where(and(eq(partnerAccounts.partnerId, partnerId), eq(partnerAccounts.externalId, externalId)))
    .for('update');
  if (!row) throw new Error(`there is no account ${externalId}`);
  if (!row.closedAt) throw new Error(`account ${externalId} is not closed`);
  if (row.closedAt.getTime() + KEEP_CLOSED_DAYS * DAY_MS <= Date.now()) {
    throw new Error(`account ${externalId} was closed more than ${KEEP_CLOSED_DAYS} days ago: its content is being erased`);
  }
  await withTenantTx(
    row.workspaceId,
    async () => {
      const [tenant] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, row.workspaceId));
      await tx.update(tenants).set({ deletedAt: null, slug: freshSlug(tenant!.name) }).where(eq(tenants.id, row.workspaceId));
    },
    tx
  );
  await tx.update(partnerAccounts).set({ closedAt: null }).where(eq(partnerAccounts.id, row.id));
  return { workspaceId: row.workspaceId };
}
