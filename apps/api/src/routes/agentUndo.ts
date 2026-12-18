import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or } from 'drizzle-orm';
import {
  auditEvents,
  documents,
  pagePendingContributors,
  suggestions,
  versions,
  withTenantTx,
  type DbTransaction,
} from '@kinote/db';
import { AppError } from '@kinote/contracts';
import { takePageSnapshot, type Actor } from '@kinote/core';
import type { CollabClient } from '@kinote/shared';
import { archivePageTx, lockPage, movePage, restorePage, restorePageVersion } from './pages.js';

/** How a page goes back: searchable again with no review (it was approved before), or waiting again. */
type Review = 'skip' | 'force';

/**
 * Everything an agent changed directly since a time that Stop and undo reverses (its captures are undone
 * separately, as before), worked out from what Kinote already records: pages it created
 * (`documents.created_by`), versions it wrote, and its `page.archived` / `page.moved` / `page.restored` audit rows.
 * Anything a person changed after the agent is kept and counted instead.
 */
export interface UndoPlan {
  /** Pages it created, children before parents: archived. */
  created: string[];
  /** Pages it edited: put back to the version from before its first edit. */
  edited: Array<{ pageId: string; versionNumber: number; review: Review }>;
  /** Pages it deleted, the last deleted first (parents come back before children): restored as they were. */
  deleted: Array<{ pageId: string; review: Review }>;
  /** Pages it moved: back where they were. */
  moved: Array<{ pageId: string; spaceId: string; parentId: string | null }>;
  /** Pages it restored: archived again. */
  restored: string[];
  /** Its open suggestions: withdrawn. */
  suggestionIds: string[];
  /** Changes left because someone else changed the page after the agent. */
  kept: number;
  /** Files it replaced: not undone, listed so a person can go back a version. */
  filesNotUndone: Array<{ id: string; title: string }>;
}

export interface UndoCounts {
  created: number;
  edited: number;
  deleted: number;
  moved: number;
  restored: number;
  suggestions: number;
  kept: number;
  filesNotUndone: Array<{ id: string; title: string }>;
}

export const countsOf = (p: UndoPlan): UndoCounts => ({
  created: p.created.length,
  edited: p.edited.length,
  deleted: p.deleted.length,
  moved: p.moved.length,
  restored: p.restored.length,
  suggestions: p.suggestionIds.length,
  kept: p.kept,
  filesNotUndone: p.filesNotUndone,
});

/** Was a version ever searchable? Its status may since be `superseded`, so `indexed_at` decides. */
const reviewOf = (v: { indexedAt: Date | null; status: string }): Review =>
  v.indexedAt !== null || v.status === 'indexed' || v.status === 'indexing' ? 'skip' : 'force';

/** Did anyone but this agent write a version of the page after `after`, or change it live since its last snapshot? */
async function othersChanged(tx: DbTransaction, tenantId: string, agentId: string, pageId: string, after: Date): Promise<boolean> {
  const notAgent = or(ne(versions.createdByType, 'agent'), ne(versions.createdBy, agentId));
  const [v] = await tx
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, pageId), gte(versions.createdAt, after), notAgent))
    .limit(1);
  if (v) return true;
  const [live] = await tx
    .select({ id: pagePendingContributors.principalId })
    .from(pagePendingContributors)
    .where(
      and(
        eq(pagePendingContributors.tenantId, tenantId),
        eq(pagePendingContributors.pageId, pageId),
        or(ne(pagePendingContributors.principalType, 'agent'), ne(pagePendingContributors.principalId, agentId))
      )
    )
    .limit(1);
  return Boolean(live);
}

async function agentAudit(tx: DbTransaction, tenantId: string, agentId: string, type: string, since: Date) {
  return tx
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.tenantId, tenantId),
        eq(auditEvents.actorType, 'agent'),
        eq(auditEvents.actorId, agentId),
        eq(auditEvents.type, type),
        gte(auditEvents.createdAt, since)
      )
    )
    .orderBy(asc(auditEvents.createdAt));
}

/** The plan, without changing anything: what GET .../stop-preview shows, and what Stop and undo then does. */
export async function planAgentUndo(actor: Actor, agentId: string, since: Date): Promise<UndoPlan> {
  const tenantId = actor.tenantId;
  return withTenantTx(tenantId, async (tx) => {
    let kept = 0;

    // Pages it created since, still live.
    const createdRows = await tx
      .select({ id: documents.id, createdAt: documents.createdAt })
      .from(documents)
      .where(
        and(
          eq(documents.tenantId, tenantId),
          eq(documents.createdByType, 'agent'),
          eq(documents.createdBy, agentId),
          gte(documents.createdAt, since),
          eq(documents.kind, 'page'),
          isNull(documents.archivedAt)
        )
      );
    const madeByIt = new Set<string>();
    {
      const all = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.tenantId, tenantId), eq(documents.createdByType, 'agent'), eq(documents.createdBy, agentId), gte(documents.createdAt, since)));
      for (const d of all) madeByIt.add(d.id);
    }
    let toArchive = new Set<string>();
    for (const d of createdRows) {
      if (await othersChanged(tx, tenantId, agentId, d.id, d.createdAt)) kept++;
      else toArchive.add(d.id);
    }
    // A page with a live sub-page it isn't archiving stays (and so do its ancestors in turn).
    const childrenOf = new Map<string, string[]>();
    if (toArchive.size > 0) {
      const kids = await tx
        .select({ id: documents.id, parentId: documents.parentId })
        .from(documents)
        .where(and(eq(documents.tenantId, tenantId), inArray(documents.parentId, [...toArchive]), isNull(documents.archivedAt)));
      for (const k of kids) childrenOf.set(k.parentId!, [...(childrenOf.get(k.parentId!) ?? []), k.id]);
    }
    for (let changed = true; changed; ) {
      changed = false;
      for (const id of [...toArchive]) {
        if ((childrenOf.get(id) ?? []).some((c) => !toArchive.has(c))) {
          toArchive.delete(id);
          kept++;
          changed = true;
        }
      }
    }
    const created: string[] = [];
    while (created.length < toArchive.size) {
      const before = created.length;
      for (const id of toArchive) {
        if (created.includes(id)) continue;
        if ((childrenOf.get(id) ?? []).every((c) => created.includes(c))) created.push(id);
      }
      if (created.length === before) break; // no cycle is possible in a tree; guards the loop anyway
    }
    toArchive = new Set(created);

    // Versions it wrote since, on pages and files it didn't create since: deleted ones too, since a page it edited
    // and then deleted must come back with the text from before its edit.
    const written = await tx
      .select({ documentId: versions.documentId, number: versions.number, createdAt: versions.createdAt, kind: documents.kind, title: documents.title })
      .from(versions)
      .innerJoin(documents, and(eq(documents.tenantId, versions.tenantId), eq(documents.id, versions.documentId)))
      .where(
        and(eq(versions.tenantId, tenantId), eq(versions.createdByType, 'agent'), eq(versions.createdBy, agentId), gte(versions.createdAt, since))
      )
      .orderBy(asc(versions.number));
    const byDoc = new Map<string, typeof written>();
    for (const v of written) {
      if (madeByIt.has(v.documentId)) continue;
      byDoc.set(v.documentId, [...(byDoc.get(v.documentId) ?? []), v]);
    }
    const edited: UndoPlan['edited'] = [];
    const filesNotUndone: UndoPlan['filesNotUndone'] = [];
    for (const [pageId, vs] of byDoc) {
      if (vs[0]!.kind === 'file') {
        filesNotUndone.push({ id: pageId, title: vs[0]!.title });
        continue;
      }
      const [target] = await tx
        .select({ number: versions.number, indexedAt: versions.indexedAt, status: versions.status, contentHash: versions.contentHash })
        .from(versions)
        .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, pageId), lt(versions.number, vs[0]!.number)))
        .orderBy(desc(versions.number))
        .limit(1);
      const [now] = await tx
        .select({ contentHash: versions.contentHash })
        .from(versions)
        .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, pageId)))
        .orderBy(desc(versions.number))
        .limit(1);
      // Already back to the earlier text (an earlier Stop and undo): nothing to do.
      if (target && now && now.contentHash === target.contentHash) {
        const [liveOthers] = await tx
          .select({ id: pagePendingContributors.principalId })
          .from(pagePendingContributors)
          .where(and(eq(pagePendingContributors.tenantId, tenantId), eq(pagePendingContributors.pageId, pageId)))
          .limit(1);
        if (!liveOthers) continue;
      }
      // Anyone else's version after its first edit (also between two of its edits) keeps the page as it is.
      if (await othersChanged(tx, tenantId, agentId, pageId, new Date(vs[0]!.createdAt.getTime() + 1))) {
        kept++;
        continue;
      }
      if (!target) {
        kept++;
        continue;
      }
      edited.push({ pageId, versionNumber: target.number, review: reviewOf(target) });
    }

    // Pages it deleted since that are still deleted (not ones it created since).
    const deletes = await agentAudit(tx, tenantId, agentId, 'page.archived', since);
    const deleted: UndoPlan['deleted'] = [];
    const seenDeleted = new Set<string>();
    for (const row of [...deletes].reverse()) {
      if (seenDeleted.has(row.subjectId) || madeByIt.has(row.subjectId)) continue;
      seenDeleted.add(row.subjectId);
      const [d] = await tx
        .select({ archivedAt: documents.archivedAt, kind: documents.kind })
        .from(documents)
        .where(and(eq(documents.tenantId, tenantId), eq(documents.id, row.subjectId)));
      if (!d || d.archivedAt === null || d.kind !== 'page') continue;
      // It comes back in the status its last version had: searchable again, or waiting again if that was held.
      // (Nothing edits a deleted page, so its last version is the one from before the delete.)
      const [last] = await tx
        .select({ indexedAt: versions.indexedAt, status: versions.status })
        .from(versions)
        .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, row.subjectId)))
        .orderBy(desc(versions.number))
        .limit(1);
      deleted.push({ pageId: row.subjectId, review: last ? reviewOf(last) : 'force' });
    }

    // Pages it moved since: back to where they were before its first move, unless someone moved them after.
    const moves = await agentAudit(tx, tenantId, agentId, 'page.moved', since);
    const moved: UndoPlan['moved'] = [];
    const firstMove = new Map<string, (typeof moves)[number]>();
    for (const m of moves) if (!firstMove.has(m.subjectId)) firstMove.set(m.subjectId, m);
    for (const [pageId, m] of firstMove) {
      if (madeByIt.has(pageId)) continue;
      const payload = m.payload as { fromSpaceId?: string; fromParentId?: string | null };
      if (!payload.fromSpaceId) continue;
      const [here] = await tx
        .select({ spaceId: documents.spaceId, parentId: documents.parentId })
        .from(documents)
        .where(and(eq(documents.tenantId, tenantId), eq(documents.id, pageId)));
      // Already back where it was (an earlier Stop and undo): nothing to do.
      if (!here || (here.spaceId === payload.fromSpaceId && here.parentId === (payload.fromParentId ?? null))) continue;
      const [latestMove] = await tx
        .select({ actorType: auditEvents.actorType, actorId: auditEvents.actorId })
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.type, 'page.moved'), eq(auditEvents.subjectId, pageId)))
        .orderBy(desc(auditEvents.createdAt))
        .limit(1);
      if (!latestMove || latestMove.actorType !== 'agent' || latestMove.actorId !== agentId) {
        kept++;
        continue;
      }
      moved.push({ pageId, spaceId: payload.fromSpaceId, parentId: payload.fromParentId ?? null });
    }

    // Pages it restored since and that are still live: archived again, unless someone changed them after.
    const restores = await agentAudit(tx, tenantId, agentId, 'page.restored', since);
    const restored: string[] = [];
    for (const r of restores) {
      if (restored.includes(r.subjectId) || seenDeleted.has(r.subjectId)) continue;
      const [d] = await tx
        .select({ archivedAt: documents.archivedAt })
        .from(documents)
        .where(and(eq(documents.tenantId, tenantId), eq(documents.id, r.subjectId)));
      if (!d || d.archivedAt !== null) continue;
      if (await othersChanged(tx, tenantId, agentId, r.subjectId, r.createdAt)) {
        kept++;
        continue;
      }
      restored.push(r.subjectId);
    }

    const open = await tx
      .select({ id: suggestions.id })
      .from(suggestions)
      .where(
        and(
          eq(suggestions.tenantId, tenantId),
          eq(suggestions.status, 'open'),
          eq(suggestions.proposedByType, 'agent'),
          eq(suggestions.proposedBy, agentId),
          gte(suggestions.createdAt, since)
        )
      );

    return { created, edited, deleted, moved, restored, suggestionIds: open.map((s) => s.id), kept, filesNotUndone };
  });
}

/**
 * Carries out a plan as `actor` (the admin who pressed Stop and undo). What goes back skips review: it was
 * approved before, and a person is the one undoing. A step Kinote refuses now (someone got there first) is kept.
 * Returns the counts of what it actually did.
 */
export async function applyAgentUndo(actor: Actor, plan: UndoPlan, collab?: CollabClient): Promise<UndoCounts> {
  const tenantId = actor.tenantId;
  const done: UndoPlan = { created: [], edited: [], deleted: [], moved: [], restored: [], suggestionIds: [], kept: plan.kept, filesNotUndone: plan.filesNotUndone };
  const attempt = async (fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch (err) {
      if (err instanceof AppError) {
        done.kept++;
        return false;
      }
      throw err;
    }
  };

  if (plan.suggestionIds.length > 0) {
    const rows = await withTenantTx(tenantId, (tx) =>
      tx
        .update(suggestions)
        .set({ status: 'withdrawn' })
        .where(and(eq(suggestions.tenantId, tenantId), inArray(suggestions.id, plan.suggestionIds), eq(suggestions.status, 'open')))
        .returning({ id: suggestions.id })
    );
    done.suggestionIds = rows.map((r) => r.id);
  }
  for (const id of plan.restored) {
    if (await attempt(() => withTenantTx(tenantId, async (tx) => archivePageTx(tx, actor, await lockPage(tx, tenantId, id))))) done.restored.push(id);
  }
  // Deleted pages come back first, so an edit or a move it made before deleting one is undone on top of it. A page
  // whose edit is also undone takes no snapshot here: the version restore below is the one that counts.
  const reverted = new Set(plan.edited.map((e) => e.pageId));
  for (const d of plan.deleted) {
    const ok = await attempt(async () => {
      await restorePage(actor, d.pageId);
      if (reverted.has(d.pageId)) return;
      await takePageSnapshot({
        tenantId,
        pageId: d.pageId,
        reason: 'restore',
        actorType: actor.principalType as 'user' | 'agent',
        actorId: actor.principalId,
        manual: true,
        ...(d.review === 'skip' ? { skipReview: true } : { forceReview: true }),
      });
    });
    if (ok) done.deleted.push(d);
  }
  for (const e of plan.edited) {
    if (await attempt(() => restorePageVersion(actor, e.pageId, { n: String(e.versionNumber) }, collab, { review: e.review }))) done.edited.push(e);
  }
  for (const m of plan.moved) {
    const ok = await attempt(async () => {
      let parentId = m.parentId;
      if (parentId) {
        const [p] = await withTenantTx(tenantId, (tx) =>
          tx.select({ archivedAt: documents.archivedAt, spaceId: documents.spaceId }).from(documents).where(and(eq(documents.tenantId, tenantId), eq(documents.id, parentId!)))
        );
        if (!p || p.archivedAt !== null || p.spaceId !== m.spaceId) parentId = null;
      }
      await movePage(actor, m.pageId, { target_space_id: m.spaceId, target_parent_id: parentId });
    });
    if (ok) done.moved.push(m);
  }
  for (const id of plan.created) {
    if (await attempt(() => withTenantTx(tenantId, async (tx) => archivePageTx(tx, actor, await lockPage(tx, tenantId, id))))) done.created.push(id);
  }
  return countsOf(done);
}
