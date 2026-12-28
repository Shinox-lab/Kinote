import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  blockActivity,
  captures,
  collections,
  documents,
  pageFiles,
  pages,
  rowsOf,
  spaces,
  versions,
  violatesUnique,
  withTenantTx,
  type DbTransaction,
  type DocumentRow,
} from '@kinote/db';
import {
  AppError,
  CreateFolderRequestSchema,
  MoveContentsRequestSchema,
  type ContentsFailure,
  type ContentsItem,
  type ContentsResponse,
  type ContentsState,
  type DocumentSummary,
  type MoveContentsResponse,
  type NeedsPlaceResponse,
} from '@kinote/contracts';
import {
  assertValidUuid,
  fixedFolderIds,
  isTenantAdmin,
  pageSlugScope,
  requireDocumentRole,
  requireSpaceRole,
  settleHasText,
  settlePageFiles,
  slugWords,
  type Actor,
  type SpaceAccess,
} from '@kinote/core';
import { freePageSlug, requireVisibleParent } from '../documents/lifecycle.js';
import { isAwaitingApproval, isEmptyPage, isIndexFailed, isIndexing, isPendingReview, isRejected, isWithdrawn, type BadgeInput } from '../pages/badge.js';
import { indexingPausedIn } from '../usageLimits.js';
import { resolveActorNames } from '../people.js';
import { waitingInCapture } from './captureChanges.js';
import { moveFile } from './files.js';
import { createPage, movePage, toDocumentSummary } from './pages.js';

// What the drive screen reads and does: one folder's contents, and acting on several items at once.

type Doc = Pick<DocumentRow, 'id' | 'title' | 'icon' | 'parentId' | 'spaceId' | 'kind' | 'archivedAt' | 'createdByType' | 'createdBy'>;

/** The Inbox shows a person their own items alone; tenant admins see all of it. */
function ownOnly(actor: Actor, spaceKind: string): boolean {
  return spaceKind === 'inbox' && !isTenantAdmin(actor);
}
const isOwn = (actor: Actor, d: Pick<Doc, 'createdByType' | 'createdBy'>) => d.createdByType === actor.principalType && d.createdBy === actor.principalId;

/** A page and the live pages it is in, from the top of its space down; stops at one the actor can't see. */
async function pathTo(tx: DbTransaction, actor: Actor, access: SpaceAccess, pageId: string): Promise<Doc[]> {
  const path: Doc[] = [];
  let next: string | null = pageId;
  while (next && !path.some((d) => d.id === next)) {
    const [doc] = await tx.select().from(documents).where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, next)));
    if (!doc || doc.kind !== 'page' || doc.archivedAt || doc.spaceId !== access.space.id) break;
    if (ownOnly(actor, access.space.kind) && !isOwn(actor, doc)) break;
    path.unshift(doc);
    next = doc.parentId;
  }
  return path;
}

/** The plain state of a page. Text that merely has not reached search yet is fine. */
function pageState(input: BadgeInput): ContentsState {
  if (isEmptyPage(input)) return 'ok';
  if (isWithdrawn(input)) return 'hidden';
  if (isIndexFailed(input)) return 'failed';
  if (isPendingReview(input)) return 'review';
  if (isRejected(input)) return 'rejected';
  if (isIndexing(input)) return input.indexingPaused ? 'paused' : 'ok';
  if (isAwaitingApproval(input)) return 'draft';
  return input.indexingPaused && (input.liveChangedSinceSnapshot || !input.indexedVersion) ? 'paused' : 'ok';
}

function fileState(status: string | null, wasRead: boolean, paused: boolean): ContentsState {
  switch (status) {
    case 'withdrawn':
      return 'hidden';
    case 'failed':
      return wasRead ? 'failed' : 'unreadable';
    case 'extracting':
      return 'reading';
    case 'indexing':
      return paused ? 'paused' : 'ok';
    case 'pending_review':
      return 'review';
    case 'rejected':
      return 'rejected';
    default:
      return 'ok';
  }
}

/** What is directly in a folder of a space, or at its top, as a row shows it. `own`: only what the actor made. */
async function itemsIn(tx: DbTransaction, actor: Actor, { space, effectiveRole }: SpaceAccess, parentId: string | null, own: boolean): Promise<ContentsItem[]> {
  const seen = (d: Record<'spaceId' | 'archivedAt' | 'createdByType' | 'createdBy', AnyPgColumn>): SQL =>
    and(
      eq(d.spaceId, space.id),
      isNull(d.archivedAt),
      own ? and(eq(d.createdByType, actor.principalType), eq(d.createdBy, actor.principalId)) : undefined
    )!;
  const folder = alias(documents, 'folder');
  const child = alias(documents, 'child');
  const latest = alias(versions, 'latest_version');
  const indexed = alias(versions, 'indexed_version');
  const published = alias(versions, 'published_version');
  const version = (v: Record<'tenantId' | 'id', AnyPgColumn>, id: AnyPgColumn) => and(eq(v.tenantId, documents.tenantId), eq(v.id, id));

  const rows = await tx
    .select({
      doc: documents,
      hasText: pages.hasText,
      liveChanged: pages.liveChangedSinceSnapshot,
      liveUpdatedAt: pages.liveUpdatedAt,
      agentChangedAt: pages.agentChangedAt,
      latest: { id: latest.id, number: latest.number, status: latest.status, extractedKey: latest.extractedKey, sizeBytes: latest.sizeBytes, contentHash: latest.contentHash, thumbnail: latest.thumbnail, createdAt: latest.createdAt, createdByType: latest.createdByType, createdBy: latest.createdBy },
      published: { id: published.id, sizeBytes: published.sizeBytes, contentHash: published.contentHash, thumbnail: published.thumbnail, createdAt: published.createdAt, createdByType: published.createdByType, createdBy: published.createdBy },
      indexedNumber: indexed.number,
      collectionId: collections.documentId,
      itemsInside: sql<number>`(${tx.select({ n: sql`count(*)::int` }).from(child).where(and(eq(child.tenantId, documents.tenantId), eq(child.parentId, documents.id), seen(child)))})`,
    })
    .from(documents)
    .leftJoin(folder, and(eq(folder.tenantId, documents.tenantId), eq(folder.id, documents.parentId), eq(folder.kind, 'page'), seen(folder)))
    .leftJoin(pages, and(eq(pages.tenantId, documents.tenantId), eq(pages.documentId, documents.id)))
    .leftJoin(latest, version(latest, documents.latestVersionId))
    .leftJoin(indexed, version(indexed, documents.indexedVersionId))
    .leftJoin(published, version(published, documents.publishedVersionId))
    .leftJoin(collections, and(eq(collections.tenantId, documents.tenantId), eq(collections.documentId, documents.id)))
    .where(and(eq(documents.tenantId, actor.tenantId), seen(documents), parentId === null ? isNull(folder.id) : eq(documents.parentId, parentId)))
    .orderBy(sql`${documents.kind} DESC`, asc(documents.title), asc(documents.id));

  const pageIds = rows.filter((r) => r.doc.kind === 'page').map((r) => r.doc.id);
  const settled = await settleHasText(tx, actor.tenantId, rows.filter((r) => r.doc.kind === 'page' && r.hasText === null).map((r) => r.doc.id));
  const lastEdits = pageIds.length
    ? await tx
        .selectDistinctOn([blockActivity.pageId], { pageId: blockActivity.pageId, type: blockActivity.actorType, id: blockActivity.actorId })
        .from(blockActivity)
        .where(and(eq(blockActivity.tenantId, actor.tenantId), inArray(blockActivity.pageId, pageIds)))
        .orderBy(blockActivity.pageId, sql`${blockActivity.changedAt} DESC`)
    : [];
  const editor = new Map(lastEdits.map((e) => [e.pageId, e]));
  const fixed = pageIds.length ? await fixedFolderIds(tx, actor.tenantId) : new Set<string>();
  const paused = await indexingPausedIn(tx, actor.tenantId);
  let shown = new Set<string>();
  if (parentId !== null && rows.some((r) => r.doc.kind === 'file')) {
    await settlePageFiles(tx, actor.tenantId, { pageIds: [parentId] });
    shown = new Set((await tx.select({ id: pageFiles.fileId }).from(pageFiles).where(and(eq(pageFiles.tenantId, actor.tenantId), eq(pageFiles.pageId, parentId)))).map((r) => r.id));
  }

  const items = rows.map((r) => {
    const { doc } = r;
    const base = { id: doc.id, kind: doc.kind, title: doc.title, icon: doc.icon, itemsInside: r.itemsInside, isCollection: r.collectionId !== null };
    if (doc.kind === 'page') {
      const by = editor.get(doc.id);
      const hasText = r.hasText ?? settled.get(doc.id) ?? true;
      return {
        ...base,
        hasText,
        inText: false,
        state: pageState({
          hasText,
          liveChangedSinceSnapshot: r.liveChanged ?? false,
          agentChangedAt: r.agentChangedAt,
          spaceReviewRequired: space.reviewRequired,
          latestVersion: r.latest,
          indexedVersion: r.indexedNumber !== null ? { number: r.indexedNumber } : null,
          indexingPaused: paused,
        }),
        changedAt: r.liveUpdatedAt ?? doc.createdAt,
        by: by ? { type: by.type, id: by.id } : { type: doc.createdByType, id: doc.createdBy },
        versionId: null,
        sizeBytes: null,
        contentHash: null,
        fixed: fixed.has(doc.id),
        fromSource: false,
        thumbnail: null,
      };
    }
    const viewer = effectiveRole === 'viewer';
    const ver = viewer ? r.published : r.latest;
    const removed = doc.sourceDeletedAt !== null && doc.placement === 'synced';
    return {
      ...base,
      hasText: true,
      inText: shown.has(doc.id),
      state: removed ? ('removed' as const) : viewer && r.published ? ('ok' as const) : fileState(r.latest?.status ?? null, r.latest?.extractedKey != null, paused),
      changedAt: ver?.createdAt ?? doc.createdAt,
      by: ver ? { type: ver.createdByType, id: ver.createdBy } : { type: doc.createdByType, id: doc.createdBy },
      versionId: ver?.id ?? null,
      sizeBytes: ver?.sizeBytes ?? null,
      contentHash: ver?.contentHash ?? null,
      fixed: false,
      fromSource: doc.placement === 'synced' && doc.sourceId !== null,
      thumbnail: ver?.thumbnail ?? null,
    };
  });
  const names = await resolveActorNames(tx, actor.tenantId, items.map((i) => i.by));
  return items.map(({ by, changedAt, ...i }) => ({ ...i, changedAt: changedAt.toISOString(), changedBy: names.get(`${by.type}:${by.id}`) ?? null }));
}

/**
 * `GET /spaces/:id/contents?parent=`: what is directly in a folder, or at the top of the space, with what a row shows
 * and the way to it (viewer). An item whose folder is not there for the actor (deleted, or someone else's in the Inbox)
 * is listed at the top, so nothing is out of reach. A viewer gets a file's published version and nothing of another.
 */
export async function getContents(actor: Actor, spaceId: string, query: unknown): Promise<ContentsResponse> {
  const parentId = (query as { parent?: unknown } | undefined)?.parent || null;
  return withTenantTx(actor.tenantId, async (tx) => {
    const access = await requireSpaceRole(tx, actor, spaceId, 'viewer', { allowArchived: true });
    const { space, effectiveRole } = access;
    let path: Doc[] = [];
    if (parentId !== null) {
      if (typeof parentId !== 'string') throw new AppError('parent_not_found');
      assertValidUuid(parentId, 'parent_not_found');
      path = await pathTo(tx, actor, access, parentId.toLowerCase());
      if (path.length === 0) throw new AppError('parent_not_found');
    }

    return {
      space: { id: space.id, name: space.name, slug: space.slug, myRole: effectiveRole, reviewRequired: space.reviewRequired },
      path: path.map((d) => ({ id: d.id, title: d.title, icon: d.icon })),
      items: await itemsIn(tx, actor, access, parentId === null ? null : path.at(-1)!.id, ownOnly(actor, space.kind)),
    };
  });
}

/** Items one look at what needs a place shows. */
const NEEDS_PLACE_MOST = 200;

/**
 * `GET /needs-place`: the actor's own pages and files in no space yet (underneath: in the Inbox), admins included, with
 * why Capture left them. What Capture is still working on is left out.
 */
export async function needsPlace(actor: Actor): Promise<NeedsPlaceResponse> {
  return withTenantTx(actor.tenantId, async (tx) => {
    const fromCapture = await waitingInCapture(tx, actor);
    const [inbox] = await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.tenantId, actor.tenantId), eq(spaces.kind, 'inbox')));
    if (!inbox || actor.partnerPerson) return { items: [], total: 0, fromCapture };
    const access = await requireSpaceRole(tx, actor, inbox.id, 'viewer');
    const all = await itemsIn(tx, actor, access, null, true);
    const files = all.filter((i) => i.kind === 'file').map((i) => i.id);
    const sent = files.length
      ? await tx.select({ fileId: captures.fileId, status: captures.status, reason: captures.fileReason }).from(captures).where(and(eq(captures.tenantId, actor.tenantId), inArray(captures.fileId, files))).orderBy(captures.createdAt)
      : [];
    const capture = new Map(sent.map((c) => [c.fileId, c]));
    const items = all
      .filter((i) => !['queued', 'routing'].includes(capture.get(i.id)?.status ?? ''))
      .sort((a, b) => b.changedAt.localeCompare(a.changedAt));
    return { items: items.slice(0, NEEDS_PLACE_MOST).map((i) => ({ ...i, spaceId: inbox.id, reason: capture.get(i.id)?.reason ?? null })), total: items.length, fromCapture };
  });
}

/** Why one item of several stayed as it was: the end of "Services could not be moved: …". */
const REASONS: Partial<Record<string, string>> = {
  page_not_found: 'it is no longer here',
  document_not_found: 'it is no longer here',
  folder_fixed: 'it belongs to your website',
  folder_fixed_inside: 'something inside it belongs to your website',
  parent_cycle: "it can't go inside itself",
  forbidden: "you can't change it",
  page_archived: 'it is in Trash',
  space_archived: 'its space is archived',
  managed_by_source: 'its source looks after it',
  internal_error: 'something went wrong, so try again',
};

export interface Picked {
  /** The items to act on, those inside another picked one left out: they go with it. */
  picked: DocumentRow[];
  /** What is not there for the actor. */
  missing: ContentsFailure[];
}

/**
 * The chosen items in the order chosen. One the actor can't see is reported by its id alone. With `each`, those inside
 * another picked one are kept, after it: what comes back from Trash does not bring what was deleted before it.
 */
export async function pickItems(tx: DbTransaction, actor: Actor, ids: string[], opts: { each?: boolean } = {}): Promise<Picked> {
  const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
  const found = new Map((await tx.select().from(documents).where(and(eq(documents.tenantId, actor.tenantId), inArray(documents.id, wanted)))).map((d) => [d.id, d]));
  const picked: DocumentRow[] = [];
  const missing: ContentsFailure[] = [];
  for (const id of wanted) {
    const doc = found.get(id);
    try {
      if (!doc) throw new AppError('document_not_found');
      await requireDocumentRole(tx, actor, doc, 'viewer', { notFound: 'document_not_found', allowArchived: true });
      picked.push(doc);
    } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'document_not_found') throw err;
      missing.push({ id, title: '', error: err.code, message: REASONS[err.code]! });
    }
  }
  const outer: DocumentRow[] = [];
  for (let left = picked; left.length > 0; ) {
    const inside = await insideAnother(tx, actor.tenantId, left.map((d) => d.id));
    const top = left.filter((d) => !inside.has(d.id));
    outer.push(...top);
    if (!opts.each || top.length === 0) break;
    left = left.filter((d) => inside.has(d.id));
  }
  return { picked: outer, missing };
}

/** Which of these documents are somewhere inside another of them. */
async function insideAnother(tx: DbTransaction, tenantId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length < 2) return new Set();
  const list = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
  const res = await tx.execute(sql`
    WITH RECURSIVE up AS (
      SELECT d.id AS item, d.parent_id AS above FROM documents d WHERE d.tenant_id = ${tenantId}::uuid AND d.id IN (${list})
      UNION
      SELECT up.item, p.parent_id FROM documents p JOIN up ON p.id = up.above WHERE p.tenant_id = ${tenantId}::uuid
    )
    SELECT DISTINCT item FROM up WHERE above IN (${list}) AND above <> item
  `);
  return new Set(rowsOf<{ item: string }>(res).map((r) => r.item));
}

/** One item's failure for the reply. An error nobody planned for is logged and does not stop the others. */
export function failureOf(doc: Pick<DocumentRow, 'id' | 'title'>, err: unknown, fixed: ReadonlySet<string>, log: (err: unknown) => void): ContentsFailure {
  const code = err instanceof AppError ? err.code : 'internal_error';
  if (!(err instanceof AppError)) log(err);
  const inside = err instanceof AppError ? err.details?.inside : undefined;
  if (inside) return { id: doc.id, title: doc.title, error: code, message: `“${inside}” inside it belongs to your website` };
  const reason = code === 'folder_fixed' && !fixed.has(doc.id) ? 'folder_fixed_inside' : code;
  return { id: doc.id, title: doc.title, error: code, message: REASONS[reason] ?? 'it was refused' };
}

/**
 * `POST /contents/move`: moves up to 200 pages and files to one place, one by one, so one refusal leaves the rest
 * moved. The place is checked first and fails the whole request. An item already there is answered as moved and
 * left alone. `canUndo` is false when moving back would not leave the item as it was: it lost its approval on the way
 * in, or would on the way back.
 */
export async function moveContents(actor: Actor, input: unknown, log: (err: unknown) => void = () => {}): Promise<MoveContentsResponse> {
  const { ids, target_space_id, target_parent_id } = MoveContentsRequestSchema.parse(input);
  const target = target_parent_id?.toLowerCase() ?? null;
  const plan = await withTenantTx(actor.tenantId, async (tx) => {
    const { space, effectiveRole } = await requireSpaceRole(tx, actor, target_space_id, 'editor');
    if (target) await requireVisibleParent(tx, actor, target, target_space_id);
    const { picked, missing } = await pickItems(tx, actor, ids);
    /** Spaces where what the actor moves in would wait for someone else's approval. */
    const waits = new Map([[space.id, space.reviewRequired && !approves(effectiveRole)]]);
    for (const id of new Set(picked.map((d) => d.spaceId))) {
      if (waits.has(id)) continue;
      const from = await requireSpaceRole(tx, actor, id, 'viewer', { allowArchived: true });
      waits.set(id, from.space.reviewRequired && !approves(from.effectiveRole));
    }
    return { space, picked, missing, waits, fixed: await fixedFolderIds(tx, actor.tenantId) };
  });

  const moved: MoveContentsResponse['moved'] = [];
  const failed: ContentsFailure[] = [];
  for (const doc of plan.picked) {
    const from = { id: doc.id, title: doc.title, fromSpaceId: doc.spaceId, fromParentId: doc.parentId };
    if (doc.spaceId === plan.space.id && doc.parentId === target && !doc.archivedAt) {
      moved.push({ ...from, canUndo: false });
      continue;
    }
    try {
      await (doc.kind === 'page' ? movePage : moveFile)(actor, doc.id, { target_space_id, target_parent_id: target });
      const across = doc.spaceId !== plan.space.id;
      moved.push({ ...from, canUndo: !(across && (plan.waits.get(plan.space.id) || plan.waits.get(doc.spaceId))) });
    } catch (err) {
      failed.push(failureOf(doc, err, plan.fixed, log));
    }
  }
  return { moved, failed: [...failed, ...plan.missing] };
}

const approves = (role: SpaceAccess['effectiveRole']) => role === 'reviewer' || role === 'admin';

/**
 * `POST /contents/folders`: a page with nothing on it, given an address nobody has to think of (editor). The same
 * `client_ref` by the same person answers the folder already made, wherever it is now.
 */
export async function createFolder(actor: Actor, input: unknown): Promise<DocumentSummary> {
  const { space_id, parent_id, name, client_ref } = CreateFolderRequestSchema.parse(input);
  const earlier = () =>
    withTenantTx(actor.tenantId, async (tx) => {
      const [doc] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.createdBy, actor.principalId), eq(documents.clientRef, client_ref!)));
      if (!doc) return null;
      await requireDocumentRole(tx, actor, doc, 'viewer');
      return toDocumentSummary(doc);
    });

  for (let attempt = 1; ; attempt++) {
    const made = client_ref ? await earlier() : null;
    if (made) return made;
    try {
      return await withTenantTx(actor.tenantId, async (tx) => {
        const { space } = await requireSpaceRole(tx, actor, space_id, 'editor');
        const slugScope = pageSlugScope(space.kind, { createdByType: actor.principalType, createdBy: actor.principalId });
        const slug = await freePageSlug(tx, actor.tenantId, { spaceId: space.id, slugScope }, slugWords(name));
        const { id } = await createPage(actor, { space_id, parent_id, title: name, slug, markdown: '' }, tx, client_ref ?? null);
        const [doc] = await tx.select().from(documents).where(and(eq(documents.tenantId, actor.tenantId), eq(documents.id, id)));
        return toDocumentSummary(doc!);
      });
    } catch (err) {
      // Someone took the address, or the same request came twice at once: look again.
      if (attempt === 3 || !(violatesUnique(err, 'pages_space_slug_idx') || violatesUnique(err, 'documents_client_ref_idx'))) throw err;
    }
  }
}
