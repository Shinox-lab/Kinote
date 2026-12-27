import { randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { documents, spaces, versions, violatesUnique, withTenantTx, type DbTransaction, type DocumentRow } from '@kinote/db';
import { AppError } from '@kinote/contracts';
import { capturesAlwaysReviewed, pageSlug, requireDocumentRole, takePageSnapshot, type Actor } from '@kinote/core';
import { createPage, movePage, restorePageToSearch } from '../../routes/pages.js';
import { shortId } from '../format.js';
import { OUTPUT, pageState, reviewMarker, reviewRef } from '../results.js';
import { resolvePageRef, resolveSpaceRef, ToolError } from '../refs.js';
import { defineTool, type ToolContext, type ToolOutput } from '../tool.js';

/** Where `under` points: a page (the new place is its child) or a space (its top level). */
interface Place {
  spaceId: string;
  parentId: string | null;
  /** `"<page title>"` or `the top of <space>`. */
  label: string;
}

const topOf = (spaceName: string) => `the top of ${spaceName}`;

/** A page ref first, then a space name or id; a miss is the space refusal (it lists the readable spaces). */
export async function resolvePlace(tx: DbTransaction, actor: Actor, under: string): Promise<Place> {
  try {
    const doc = await resolvePageRef(tx, actor, under);
    return { spaceId: doc.spaceId, parentId: doc.id, label: `"${doc.title}"` };
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
  }
  const space = await resolveSpaceRef(tx, actor, under);
  return { spaceId: space.id, parentId: null, label: topOf(space.name) };
}

/** Where a document now is, as a label. */
async function placeOf(tx: DbTransaction, tenantId: string, doc: { spaceId: string; parentId: string | null }): Promise<string> {
  if (doc.parentId) {
    const [parent] = await tx
      .select({ title: documents.title })
      .from(documents)
      .where(and(eq(documents.tenantId, tenantId), eq(documents.id, doc.parentId)));
    if (parent) return `"${parent.title}"`;
  }
  const [space] = await tx.select({ name: spaces.name }).from(spaces).where(and(eq(spaces.tenantId, tenantId), eq(spaces.id, doc.spaceId)));
  return topOf(space?.name ?? 'its space');
}

/** A document's latest version (id, status), or null for a page with none yet. */
async function latestOf(tx: DbTransaction, tenantId: string, docId: string) {
  const [v] = await tx
    .select({ id: versions.id, number: versions.number, status: versions.status })
    .from(versions)
    .where(and(eq(versions.tenantId, tenantId), eq(versions.documentId, docId)))
    .orderBy(desc(versions.number))
    .limit(1);
  return v ?? null;
}

/** One plain sentence for a refusal from the page routes; anything else is rethrown. */
function refusal(err: unknown, forbidden: string): never {
  if (err instanceof AppError) {
    const text: Record<string, string> = {
      forbidden,
      parent_cycle: "A page can't go inside itself or its own sub-pages.",
      parent_not_found: 'No page there that this agent can read. Use kinote_browse to find it.',
      page_not_found: 'No page there that this agent can read. Use kinote_browse to find it.',
      slug_taken: 'A page with the same address is already there.',
      page_archived: 'The page is deleted. Restore it first with kinote_restore.',
      space_archived: 'That space is archived.',
    };
    if (text[err.code]) throw new ToolError(text[err.code]!);
  }
  throw err;
}

/** A new page's first version, made as the agent; null for a page without text. */
async function firstVersion(tenantId: string, pageId: string, agentId: string) {
  const forceReview = await withTenantTx(tenantId, (tx) => capturesAlwaysReviewed(tx, { tenantId, type: 'agent', id: agentId }));
  return takePageSnapshot({ tenantId, pageId, reason: 'agent', actorType: 'agent', actorId: agentId, manual: false, forceReview });
}

/** The page this agent already made with this `client_ref`, deleted ones included. */
async function madeEarlier(actor: Actor, clientRef: string): Promise<DocumentRow | null> {
  const [doc] = await withTenantTx(actor.tenantId, (tx) =>
    tx
      .select()
      .from(documents)
      .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.createdBy, actor.principalId), eq(documents.clientRef, clientRef)))
  );
  return doc ?? null;
}

/** What a repeated create answers: the page as it is now, wherever it is and whatever it says. */
async function answerEarlier(ctx: ToolContext, doc: DocumentRow): Promise<ToolOutput> {
  const { tenantId } = ctx.actor;
  ctx.touch([doc.id]);
  if (doc.archivedAt) {
    throw new ToolError(`The page made with this client_ref (${shortId(doc.id)}) is deleted. Bring it back with kinote_restore, or use a new client_ref for a new page.`);
  }
  await withTenantTx(tenantId, (tx) => requireDocumentRole(tx, ctx.actor, doc, 'viewer')).catch((err) => {
    throw err instanceof AppError ? new ToolError('The page made with this client_ref is now where this agent cannot read. A person can move it back.') : err;
  });
  // A first call that stopped halfway left the page without its version.
  if (!doc.latestVersionId) await firstVersion(tenantId, doc.id, ctx.agent.agentId);
  const { label, latest } = await withTenantTx(tenantId, async (tx) => ({ label: await placeOf(tx, tenantId, doc), latest: await latestOf(tx, tenantId, doc.id) }));
  const held = latest?.status === 'pending_review' ? latest.id : null;
  return {
    text: `Already created "${doc.title}" (${shortId(doc.id)}) under ${label}${held ? ` — ${reviewMarker(held)}` : ''}.`,
    structured: {
      page_id: doc.id,
      title: doc.title,
      space_id: doc.spaceId,
      parent_id: doc.parentId,
      version: latest?.number ?? null,
      state: pageState(latest?.status ?? null),
      created: false,
      ...reviewRef(ctx, held),
    },
  };
}

export const createTool = defineTool({
  name: 'kinote_create',
  annotations: { title: 'Create a page', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  scope: 'edit',
  limit: 'edit',
  writes: true,
  description:
    'Create a page at an exact place: under a page (its id) or at the top of a space (its name). Use kinote_capture instead to let Kinote decide where text belongs. The page waits for review where edits do.',
  input: {
    title: z.string().trim().min(1).max(200),
    under: z.string().min(1).max(200).describe('A page ID (the new page goes under it) or a space name or ID (its top level)'),
    markdown: z.string().max(1_000_000).default(''),
    client_ref: z.string().trim().min(1).max(200).optional().describe('Your own id for this page: a retry with the same one answers the page the first call made'),
  },
  output: OUTPUT.create,
  async run(args, ctx) {
    const { actor, agent } = ctx;
    const clientRef = args.client_ref ?? null;
    const earlier = clientRef ? await madeEarlier(actor, clientRef) : null;
    if (earlier) return answerEarlier(ctx, earlier);
    const place = await withTenantTx(actor.tenantId, (tx) => resolvePlace(tx, actor, args.under));
    const page = await createPage(
      actor,
      {
        space_id: place.spaceId,
        parent_id: place.parentId,
        title: args.title,
        slug: pageSlug(args.title, randomBytes(4).toString('hex')),
        markdown: args.markdown,
      },
      undefined,
      clientRef
    ).catch((err) => {
      // The same call at the same moment made it first.
      if (clientRef && violatesUnique(err, 'documents_client_ref_idx')) return null;
      return refusal(err, 'no edit access: a person can add pages there');
    });
    if (!page) return answerEarlier(ctx, (await madeEarlier(actor, clientRef!))!);
    ctx.touch([page.id]);
    const version = await firstVersion(actor.tenantId, page.id, agent.agentId);
    const held = version?.status === 'pending_review' ? version.id : null;
    const detail = held ? reviewMarker(held) : 'indexing';
    return {
      text: `Created "${page.title}" (${shortId(page.id)}) under ${place.label} — ${detail}.`,
      structured: {
        page_id: page.id,
        title: page.title,
        space_id: place.spaceId,
        parent_id: place.parentId,
        version: version?.number ?? null,
        state: pageState(version?.status ?? null),
        created: true,
        ...reviewRef(ctx, held),
      },
    };
  },
});

export const moveTool = defineTool({
  name: 'kinote_move',
  annotations: { title: 'Move a page', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  scope: 'edit',
  limit: 'edit',
  writes: true,
  description:
    'Move a page (its id) under another page (its id) or to the top of a space (its name). Everything inside it goes along. Moving to a space that needs review sends all of it back to review.',
  input: {
    page_id: z.string().min(1).max(64),
    under: z.string().min(1).max(200).describe('A page ID or a space name or ID'),
  },
  output: OUTPUT.place,
  async run(args, ctx) {
    const { actor } = ctx;
    const { doc, place } = await withTenantTx(actor.tenantId, async (tx) => ({
      doc: await resolvePageRef(tx, actor, args.page_id),
      place: await resolvePlace(tx, actor, args.under),
    }));
    ctx.touch([doc.id]);
    const moved = await movePage(actor, doc.id, { target_space_id: place.spaceId, target_parent_id: place.parentId }).catch((err) =>
      refusal(err, 'no edit access: a person can move it')
    );
    const back = doc.indexedVersionId !== null && moved.indexedVersionId === null;
    const latest = await withTenantTx(actor.tenantId, (tx) => latestOf(tx, actor.tenantId, doc.id));
    const held = latest?.status === 'pending_review' ? latest.id : null;
    return {
      text: `Moved "${doc.title}" under ${place.label}.${back ? (held ? ` It is ${reviewMarker(held)}.` : ' It waits for review again.') : ''}`,
      structured: { page_id: doc.id, space_id: place.spaceId, parent_id: place.parentId, version: latest?.number ?? null, state: pageState(latest?.status ?? null), ...reviewRef(ctx, held) },
    };
  },
});

export const restoreTool = defineTool({
  name: 'kinote_restore',
  annotations: { title: 'Restore a page', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  scope: 'edit',
  limit: 'edit',
  writes: true,
  description:
    'Bring back a deleted (archived) page by its id; kinote_browse with archived lists them. It returns under its old parent, or at the top of its space if that is gone, and into search if it was there and changes need no review; otherwise a person puts it back in.',
  input: {
    page_id: z.string().min(1).max(64),
  },
  output: OUTPUT.place,
  async run(args, ctx) {
    const { actor } = ctx;
    const doc = await withTenantTx(actor.tenantId, (tx) => resolvePageRef(tx, actor, args.page_id, { archived: true }));
    ctx.touch([doc.id]);
    const restored = await restorePageToSearch(actor, doc.id).catch((err) => refusal(err, 'no edit access: a person can restore it'));
    const { label, latest } = await withTenantTx(actor.tenantId, async (tx) => ({
      label: await placeOf(tx, actor.tenantId, restored),
      latest: await latestOf(tx, actor.tenantId, restored.id),
    }));
    const state = pageState(latest?.status ?? null);
    const next = state === 'indexing' || state === 'searchable' ? 'It is searchable again in a moment.' : 'It waits for review before it is searchable again.';
    return {
      text: `Restored "${restored.title}" under ${label}. ${next}`,
      structured: { page_id: restored.id, space_id: restored.spaceId, parent_id: restored.parentId, version: latest?.number ?? null, state, ...reviewRef(ctx, null) },
    };
  },
});

export const TREE_TOOLS = [createTool, moveTool, restoreTool] as const;
