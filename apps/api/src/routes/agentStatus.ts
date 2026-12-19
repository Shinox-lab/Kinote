import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { captureChanges, captures, documents, rowsOf, suggestions, versions, type DbTransaction } from '@kinote/db';
import type { Agent } from '@kinote/contracts';

const DAY_MS = 86_400_000;
const RECENT = 5;
const REASON_CHARS = 120;

/**
 * What waits for a person because of one agent, as the items the Reviews page lists: held versions it wrote, held
 * versions its captures produced (written by the router), and its open suggestions on pages with neither (a
 * suggestion on such a page shows inside that page's item, so it is not an item of its own). Only live pages.
 * The Agents page's count and the Reviews page's agent filter both use this, so they always agree.
 */
export interface AgentWaitingItems {
  ownVersionIds: string[];
  captureVersionIds: string[];
  suggestionIds: string[];
}

export async function agentWaitingItems(tx: DbTransaction, tenantId: string, agentIds: string[]): Promise<Map<string, AgentWaitingItems>> {
  const out = new Map<string, AgentWaitingItems>(agentIds.map((id) => [id, { ownVersionIds: [], captureVersionIds: [], suggestionIds: [] }]));
  if (agentIds.length === 0) return out;

  const own = await tx
    .select({ id: versions.id, documentId: versions.documentId, agentId: versions.createdBy })
    .from(versions)
    .innerJoin(documents, and(eq(documents.tenantId, versions.tenantId), eq(documents.id, versions.documentId), isNull(documents.archivedAt)))
    .where(
      and(eq(versions.tenantId, tenantId), eq(versions.status, 'pending_review'), eq(versions.createdByType, 'agent'), inArray(versions.createdBy, agentIds))
    );
  const viaCaptures = await tx
    .selectDistinct({ id: versions.id, documentId: versions.documentId, agentId: captures.senderId })
    .from(captureChanges)
    .innerJoin(captures, and(eq(captures.tenantId, captureChanges.tenantId), eq(captures.id, captureChanges.captureId)))
    .innerJoin(versions, and(eq(versions.tenantId, captureChanges.tenantId), eq(versions.id, captureChanges.versionId)))
    .innerJoin(documents, and(eq(documents.tenantId, versions.tenantId), eq(documents.id, versions.documentId), isNull(documents.archivedAt)))
    .where(
      and(
        eq(captureChanges.tenantId, tenantId),
        eq(captures.senderType, 'agent'),
        inArray(captures.senderId, agentIds),
        eq(versions.status, 'pending_review')
      )
    );
  const sugg = await tx
    .select({
      id: suggestions.id,
      documentId: suggestions.documentId,
      proposedByType: suggestions.proposedByType,
      proposedBy: suggestions.proposedBy,
      senderType: captures.senderType,
      senderId: captures.senderId,
    })
    .from(suggestions)
    .innerJoin(documents, and(eq(documents.tenantId, suggestions.tenantId), eq(documents.id, suggestions.documentId), isNull(documents.archivedAt)))
    .leftJoin(captures, and(eq(captures.tenantId, suggestions.tenantId), eq(captures.id, suggestions.captureId)))
    .where(
      and(
        eq(suggestions.tenantId, tenantId),
        eq(suggestions.status, 'open'),
        or(
          and(eq(suggestions.proposedByType, 'agent'), inArray(suggestions.proposedBy, agentIds)),
          and(eq(captures.senderType, 'agent'), inArray(captures.senderId, agentIds))
        )
      )
    );

  const heldDocs = new Map<string, Set<string>>(agentIds.map((id) => [id, new Set()]));
  for (const v of own) {
    out.get(v.agentId)!.ownVersionIds.push(v.id);
    heldDocs.get(v.agentId)!.add(v.documentId);
  }
  for (const v of viaCaptures) {
    const items = out.get(v.agentId)!;
    if (items.ownVersionIds.includes(v.id) || items.captureVersionIds.includes(v.id)) continue;
    items.captureVersionIds.push(v.id);
    heldDocs.get(v.agentId)!.add(v.documentId);
  }
  for (const s of sugg) {
    const agentId = s.proposedByType === 'agent' && out.has(s.proposedBy ?? '') ? s.proposedBy! : s.senderId!;
    if (!out.has(agentId) || heldDocs.get(agentId)!.has(s.documentId)) continue;
    out.get(agentId)!.suggestionIds.push(s.id);
  }
  return out;
}

export type AgentStatus = Pick<Agent, 'waiting' | 'refusals' | 'review'>;

const REFUSAL_WORDS: Record<string, string> = {
  expired: 'key expired',
  revoked: 'key revoked',
  agent_disabled: 'agent disabled',
  owner_left: 'its owner left the workspace',
};

/** A refusal's text as the page shows it: the first line, at most 120 characters. */
export const refusalReason = (text: string) => {
  const first = text.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
  return first.length > REASON_CHARS ? `${first.slice(0, REASON_CHARS - 1)}…` : first;
};

/**
 * Each agent's status for the Agents page, batched: what waits for review, what was refused in the last 24 hours
 * (refused tool calls from the audit log, refused sign-ins from each key's own note), and whether its changes wait
 * for review in each space it has a grant on.
 */
export async function agentStatuses(
  tx: DbTransaction,
  tenantId: string,
  agentsIn: Array<{ id: string; alwaysReview: boolean }>,
  grants: Array<{ principalId: string; spaceId: string; spaceName: string; reviewRequired: boolean }>,
  tokens: Array<{ id: string; agentId: string; lastRefusedAt: Date | null; lastRefusedReason: string | null; refusedCount: number }>,
  now: Date = new Date()
): Promise<Map<string, AgentStatus>> {
  const ids = agentsIn.map((a) => a.id);
  const waiting = await agentWaitingItems(tx, tenantId, ids);
  const since = new Date(now.getTime() - DAY_MS);

  const counts = ids.length
    ? rowsOf<{ actor_id: string; n: number }>(
        await tx.execute(sql`
          SELECT actor_id, count(*)::int AS n FROM audit_events
          WHERE tenant_id = ${tenantId}::uuid AND type = 'mcp.tool_call' AND actor_type = 'agent'
            AND actor_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
            AND created_at >= ${since.toISOString()}::timestamptz AND payload->>'error' IS NOT NULL
          GROUP BY actor_id`)
      )
    : [];
  const recentTool = ids.length
    ? rowsOf<{ actor_id: string; created_at: string | Date; tool: string | null; error: string }>(
        await tx.execute(sql`
          SELECT actor_id, created_at, tool, error FROM (
            SELECT actor_id, created_at, payload->>'tool' AS tool, payload->>'error' AS error,
                   row_number() OVER (PARTITION BY actor_id ORDER BY created_at DESC) AS rn
            FROM audit_events
            WHERE tenant_id = ${tenantId}::uuid AND type = 'mcp.tool_call' AND actor_type = 'agent'
              AND actor_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
              AND created_at >= ${since.toISOString()}::timestamptz AND payload->>'error' IS NOT NULL
          ) t WHERE rn <= ${RECENT}`)
      )
    : [];

  const out = new Map<string, AgentStatus>();
  for (const a of agentsIn) {
    const w = waiting.get(a.id)!;
    const refusedKeys = tokens.filter((t) => t.agentId === a.id && t.lastRefusedAt && t.lastRefusedAt >= since);
    const recent = [
      ...recentTool
        .filter((r) => r.actor_id === a.id)
        .map((r) => ({ at: new Date(r.created_at).toISOString(), source: 'tool' as const, tool: r.tool, reason: refusalReason(r.error) })),
      ...refusedKeys.map((t) => ({
        at: t.lastRefusedAt!.toISOString(),
        source: 'sign_in' as const,
        tool: null,
        reason: REFUSAL_WORDS[t.lastRefusedReason ?? ''] ?? 'refused',
      })),
    ]
      .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))
      .slice(0, RECENT);
    out.set(a.id, {
      waiting: {
        versions: w.ownVersionIds.length,
        captures: w.captureVersionIds.length,
        suggestions: w.suggestionIds.length,
        total: w.ownVersionIds.length + w.captureVersionIds.length + w.suggestionIds.length,
      },
      refusals: {
        last24h: (counts.find((c) => c.actor_id === a.id)?.n ?? 0) + refusedKeys.reduce((n, t) => n + t.refusedCount, 0),
        recent,
      },
      review: grants
        .filter((g) => g.principalId === a.id)
        .map((g) => ({ spaceId: g.spaceId, spaceName: g.spaceName, spaceRequiresReview: g.reviewRequired, changesWait: g.reviewRequired || a.alwaysReview })),
    });
  }
  return out;
}
