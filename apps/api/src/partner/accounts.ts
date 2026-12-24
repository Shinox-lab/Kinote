import { randomBytes } from 'node:crypto';
import { and, asc, count, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { agentTokens, getDb, partnerAccounts, partners, spaces, withTenantTx, type DbTransaction, type PartnerFolders } from '@kinote/db';
import { AppError, PartnerExternalIdSchema, OpenAccountSchema, type IssueAgentTokenResponse, type PartnerAccount } from '@kinote/contracts';
import type { Actor } from '@kinote/core';
import type { PartnerAuth } from '../auth/actor.js';
import { createAgent, issueAgentToken, revokeAgentToken } from '../routes/agents.js';
import { createSpace, insertTenantWithInbox, upsertSpaceGrant } from '../routes/foundations.js';
import { slugFrom } from '../routes/internal.js';
import { createPage } from '../routes/pages.js';
import { currentTemplate, FOLDERS, suggestedTopics } from './templates.js';

export type Partner = PartnerAuth;
export interface AccountOptions {
  /** The public address of this Kinote; `mcp_url` is made from it. */
  publicUrl: string | undefined;
}
type AccountRow = typeof partnerAccounts.$inferSelect;

/** Keys of one account that work at the same time, at most. */
const MAX_LIVE_KEYS = 5;
/** Read and edit, never capture; the longest life a key can have. */
const KEY = { name: 'Booking bot', scopes: ['read', 'edit'], expires_in_days: 365 };

function mcpUrl(o: AccountOptions): string {
  if (!o.publicUrl) throw new AppError('internal_error');
  return `${o.publicUrl.replace(/\/+$/, '')}/mcp`;
}

/** What this module does inside a workspace, it does as the partner's service user, its owner. */
const ownerOf = (p: Partner, workspaceId: string): Actor => ({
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
      const [space] = await tx.select({ id: spaces.id, name: spaces.name }).from(spaces).where(eq(spaces.id, row.spaceId));
      const keys = await tx
        .select()
        .from(agentTokens)
        .where(and(eq(agentTokens.tenantId, row.workspaceId), eq(agentTokens.agentId, row.agentId)))
        .orderBy(asc(agentTokens.createdAt), asc(agentTokens.id));
      return {
        external_id: row.externalId,
        account_id: row.workspaceId,
        state: row.closedAt ? 'closed' : row.suspendedAt ? 'suspended' : 'ready',
        content_kept_until: null,
        mcp_url: mcpUrl(o),
        space: space!,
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
async function findAccount(tx: DbTransaction, p: Partner, externalId: string, lock = false): Promise<AccountRow> {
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
    if (existing) return { created: false, account: await viewAccount(tx, existing, o, null) };

    // Calls for different clients count the allowance one at a time.
    const [partner] = await tx.select().from(partners).where(eq(partners.id, p.partnerId)).for('no key update');
    const [open] = await tx
      .select({ n: count() })
      .from(partnerAccounts)
      .where(and(eq(partnerAccounts.partnerId, p.partnerId), isNull(partnerAccounts.closedAt)));
    if (open!.n >= partner!.maxAccounts) throw new AppError('limit_reached');

    const slug = `${slugFrom(body.name).slice(0, 35).replace(/-+$/, '')}-${randomBytes(3).toString('hex')}`;
    const { tenant, inboxSpace } = await insertTenantWithInbox(tx, p.serviceUserId, { name: body.name, slug }, { skipFreeLimit: true });
    const actor = ownerOf(p, tenant.id);
    // Space names are unique in a workspace, and the client's own name comes first.
    if (body.name === inboxSpace.name) {
      await tx.update(spaces).set({ name: `${inboxSpace.name} (private)` }).where(eq(spaces.id, inboxSpace.id));
    }
    const space = await createSpace(actor, { name: body.name, slug: 'knowledge', review_required: false }, tx);
    const agent = await createAgent(actor, { name: KEY.name }, tx);
    await upsertSpaceGrant(actor, space.id, { principal_type: 'agent', principal_id: agent.id, role: 'editor' }, tx);
    const folders = {} as PartnerFolders;
    for (const f of FOLDERS) {
      const page = await createPage(actor, { space_id: space.id, parent_id: f.under && folders[f.under], title: f.title, slug: f.slug }, tx);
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
function changeAccount<T>(p: Partner, externalId: string, fn: (tx: DbTransaction, row: AccountRow) => Promise<T>): Promise<T> {
  return getDb().transaction(async (tx) => fn(tx, await findAccount(tx, p, externalId, true)));
}

/** A new key; the others keep working. Allowed while suspended: it works once the account is resumed. */
export async function issueKey(p: Partner, externalId: string, o: AccountOptions): Promise<PartnerAccount> {
  return changeAccount(p, externalId, async (tx, row) => {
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
