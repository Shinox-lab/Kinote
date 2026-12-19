import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { agents, agentTokens, spaceGrants, spaces, tenants, users, withTenantTx } from '@kinote/db';
import type { AgentScope } from '@kinote/contracts';
import { agentWaitingItems } from '../../routes/agentStatus.js';
import { defineTool } from '../tool.js';

/** What a key's abilities let it do directly in a space with this role: a viewer only reads (edits become suggestions). */
export function roleAbilities(role: 'viewer' | 'editor', scopes: readonly AgentScope[]): AgentScope[] {
  const allowed: AgentScope[] = role === 'editor' ? ['read', 'capture', 'edit'] : ['read'];
  return allowed.filter((s) => scopes.includes(s));
}

/** Why its changes wait in a space: the space requires review, the agent is always reviewed, both, or nothing holds them. */
export function reviewCause(spaceRequires: boolean, alwaysReview: boolean): 'space' | 'agent' | 'both' | null {
  if (spaceRequires && alwaysReview) return 'both';
  if (spaceRequires) return 'space';
  if (alwaysReview) return 'agent';
  return null;
}

const SCOPE = z.enum(['read', 'capture', 'edit']);

/** Who the agent is, what its key can do in each space, and what holds its changes: what to check before writing. */
export const whoamiTool = defineTool({
  name: 'kinote_whoami',
  annotations: { title: 'Who am I', readOnlyHint: true, openWorldHint: false },
  scope: 'read',
  limit: 'search',
  description:
    "This agent's key (abilities, expiry) and, per space, what it can do and whether its changes wait for review.",
  input: {},
  output: {
    agent: z.object({ id: z.string(), name: z.string(), always_review: z.boolean() }),
    workspace: z.object({ name: z.string(), slug: z.string() }),
    owner: z.object({ name: z.string().nullable() }),
    key: z.object({
      name: z.string(),
      prefix: z.string(),
      abilities: z.array(SCOPE),
      created_at: z.string(),
      expires_at: z.string().nullable(),
      refresh_expires_at: z.string().nullable(),
    }),
    spaces: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        role: z.enum(['viewer', 'editor']),
        can: z.array(SCOPE),
        requires_review: z.boolean(),
        changes_wait_for_review: z.boolean(),
        review_cause: z.enum(['space', 'agent', 'both']).nullable(),
      })
    ),
    waiting_for_review: z.number().int(),
    address: z.string().nullable(),
  },
  async run(_args, ctx) {
    const { actor, agent, deps } = ctx;
    const tenantId = actor.tenantId;
    const facts = await withTenantTx(tenantId, async (tx) => {
      const [row] = await tx
        .select({ name: agents.name, alwaysReview: agents.alwaysReview, ownerName: users.name, tenantName: tenants.name, tenantSlug: tenants.slug })
        .from(agents)
        .innerJoin(tenants, eq(tenants.id, agents.tenantId))
        .leftJoin(users, eq(users.id, agents.createdBy))
        .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agent.agentId)));
      const [key] = await tx.select().from(agentTokens).where(and(eq(agentTokens.tenantId, tenantId), eq(agentTokens.id, agent.tokenId)));
      const grants = await tx
        .select({ id: spaces.id, name: spaces.name, role: spaceGrants.role, reviewRequired: spaces.reviewRequired })
        .from(spaceGrants)
        .innerJoin(spaces, and(eq(spaces.tenantId, spaceGrants.tenantId), eq(spaces.id, spaceGrants.spaceId)))
        .where(and(eq(spaceGrants.tenantId, tenantId), eq(spaceGrants.principalType, 'agent'), eq(spaceGrants.principalId, agent.agentId)))
        .orderBy(spaces.name);
      const waiting = (await agentWaitingItems(tx, tenantId, [agent.agentId])).get(agent.agentId)!;
      return { row: row!, key: key!, grants, waiting };
    });
    const { row, key, grants, waiting } = facts;
    const waitingTotal = waiting.ownVersionIds.length + waiting.captureVersionIds.length + waiting.suggestionIds.length;
    const spaceList = grants.map((g) => {
      const role = g.role === 'viewer' ? 'viewer' : 'editor';
      const cause = reviewCause(g.reviewRequired, row.alwaysReview);
      return {
        id: g.id,
        name: g.name,
        role,
        can: roleAbilities(role, agent.scopes),
        requires_review: g.reviewRequired,
        changes_wait_for_review: cause !== null,
        review_cause: cause,
      } as const;
    });
    const base = deps.publicUrl?.replace(/\/+$/, '');
    const structured = {
      agent: { id: agent.agentId, name: row.name, always_review: row.alwaysReview },
      workspace: { name: row.tenantName, slug: row.tenantSlug },
      owner: { name: row.ownerName ?? null },
      key: {
        name: key.name,
        prefix: key.tokenPrefix,
        abilities: agent.scopes,
        created_at: key.createdAt.toISOString(),
        expires_at: key.expiresAt?.toISOString() ?? null,
        refresh_expires_at: key.refreshTokenHash ? (key.refreshExpiresAt?.toISOString() ?? null) : null,
      },
      spaces: spaceList,
      waiting_for_review: waitingTotal,
      address: base ? `${base}/mcp` : null,
    };
    const lines = [
      `${row.name} in ${row.tenantName} · key "${key.name}" (${agent.scopes.join(', ')})${key.expiresAt ? `, expires ${key.expiresAt.toISOString().slice(0, 10)}` : ''}`,
      ...spaceList.map(
        (s) =>
          `• ${s.name}: ${s.role}, can ${s.can.join(', ') || 'nothing'} · ${
            s.review_cause === null ? 'changes apply' : `changes wait for review (${s.review_cause === 'both' ? 'space and agent' : s.review_cause})`
          }`
      ),
      ...(spaceList.length === 0 ? ['No spaces yet: ask a workspace admin for access.'] : []),
      `${waitingTotal} ${waitingTotal === 1 ? 'change' : 'changes'} waiting for review.`,
    ];
    return { text: lines.join('\n'), structured };
  },
});
