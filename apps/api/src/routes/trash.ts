import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { auditEvents, documents, lockDocument, spaces, versions, withTenantTx, type DbTransaction, type DocumentRow } from '@kinote/db';
import {
  AppError,
  ContentsIdsRequestSchema,
  type ContentsFailure,
  type RestoreContentsResponse,
  type TrashContentsResponse,
  type TrashResponse,
} from '@kinote/contracts';
import {
  capturesAlwaysReviewed,
  fixedFolderIds,
  putInTrash,
  requireDocumentRole,
  requireSpaceRole,
  takeFromTrash,
  UNDO_WINDOW_MS,
  isTenantAdmin,
  type Actor,
  type SpaceAccess,
} from '@kinote/core';
import { lockContents, requireVisibleParent, versionToRestore } from '../documents/lifecycle.js';
import { resolveActorNames } from '../people.js';
import { readableSpaces } from './updates.js';
import { failureOf, pickItems } from './contents.js';

type Log = (err: unknown) => void;
/** Items one look at Trash shows. */
const TRASH_PAGE = 200;

const isOwn = (actor: Actor, d: Pick<DocumentRow, 'createdByType' | 'createdBy'>) => d.createdByType === actor.principalType && d.createdBy === actor.principalId;

/** Runs one step per chosen item, each in its own transaction, so one refusal leaves the others done. */
async function each<T>(actor: Actor, input: unknown, log: Log, pick: { each?: boolean }, step: (tx: DbTransaction, doc: DocumentRow, fixed: Set<string>) => Promise<T>): Promise<{ done: T[]; failed: ContentsFailure[] }> {
  const { ids } = ContentsIdsRequestSchema.parse(input);
  const { picked, missing, fixed } = await withTenantTx(actor.tenantId, async (tx) => ({ ...(await pickItems(tx, actor, ids, pick)), fixed: await fixedFolderIds(tx, actor.tenantId) }));
  const done: T[] = [];
  const failed: ContentsFailure[] = [];
  for (const { id, title } of picked) {
    try {
      done.push(await withTenantTx(actor.tenantId, async (tx) => step(tx, await lockDocument(tx, actor.tenantId, id), fixed)));
    } catch (err) {
      failed.push(failureOf({ id, title }, err, fixed, log));
    }
  }
  return { done, failed: [...failed, ...missing] };
}

/**
 * `POST /contents/trash`: deletes up to 200 pages and files with everything inside them (editor). Each is all or
 * nothing: a partner's folder inside, or in the Inbox something of someone else's, keeps the whole item where it is.
 */
export async function trashContents(actor: Actor, input: unknown, log: Log = () => {}): Promise<TrashContentsResponse> {
  const { done, failed } = await each(actor, input, log, {}, async (tx, doc, fixed) => {
    const { space } = await requireDocumentRole(tx, actor, doc, 'editor');
    if (doc.archivedAt) throw new AppError('page_archived');
    const inside = (await lockContents(tx, doc)).filter((d) => d.archivedAt === null);
    if (actor.principalType === 'user') {
      if (fixed.has(doc.id)) throw new AppError('folder_fixed');
      const stops = inside.find((d) => fixed.has(d.id));
      if (stops) throw new AppError('folder_fixed', undefined, { inside: stops.title });
    }
    if (space.kind === 'inbox' && !isTenantAdmin(actor) && inside.some((d) => !isOwn(actor, d))) throw new AppError('forbidden');
    for (const d of inside) await putInTrash(tx, actor, d, doc.id);
    await putInTrash(tx, actor, doc, doc.id, inside.length > 0 ? { itemsInside: inside.length } : {});
    return { id: doc.id, title: doc.title, itemsInside: inside.length };
  });
  return { trashed: done, failed };
}

/**
 * `POST /trash/restore`: brings back what one delete took, for each chosen item (editor), to its folder or, when that
 * is gone, the top of its space. Text goes back into search as it was, except in a space with review for someone who
 * can't approve there: unless they deleted it themselves within the hour, its newest version waits for approval.
 */
export async function restoreContents(actor: Actor, input: unknown, log: Log = () => {}): Promise<RestoreContentsResponse> {
  const { done, failed } = await each(actor, input, log, { each: true }, async (tx, doc) => {
    const access = await requireDocumentRole(tx, actor, doc, 'editor', { lock: 'share' });
    const at = async (parentId: string | null) => ({ id: doc.id, title: doc.title, spaceId: doc.spaceId, parentId, place: await placeName(tx, access, parentId) });
    if (!doc.archivedAt) return { ...(await at(doc.parentId)), waiting: false };

    let parentId = doc.parentId;
    if (parentId) {
      await requireVisibleParent(tx, actor, parentId, doc.spaceId).catch((err) => {
        if (!(err instanceof AppError)) throw err;
        parentId = null;
      });
    }
    const inside =
      doc.trashId === doc.id
        ? await tx
            .select()
            .from(documents)
            .where(and(eq(documents.tenantId, actor.tenantId), eq(documents.trashId, doc.id), ne(documents.id, doc.id), isNotNull(documents.archivedAt)))
            .orderBy(documents.id)
            .for('update')
        : [];
    if (doc.trashId === null) await markOldDelete(tx, doc);
    const asItWas = await comesBackAsItWas(tx, actor, access, doc);
    let waiting = await takeFromTrash(tx, actor, doc, { parentId, asItWas });
    for (const d of inside) waiting = (await takeFromTrash(tx, actor, d, { parentId: d.parentId, asItWas })) || waiting;
    return { ...(await at(parentId)), waiting };
  });
  return { restored: done, failed };
}

async function placeName(tx: DbTransaction, access: SpaceAccess, parentId: string | null): Promise<string> {
  if (!parentId) return access.space.name;
  const [parent] = await tx.select({ title: documents.title }).from(documents).where(and(eq(documents.tenantId, access.space.tenantId), eq(documents.id, parentId)));
  return parent?.title ?? access.space.name;
}

async function comesBackAsItWas(tx: DbTransaction, actor: Actor, access: SpaceAccess, doc: DocumentRow): Promise<boolean> {
  if (actor.principalType === 'agent') {
    return !access.space.reviewRequired && !(await capturesAlwaysReviewed(tx, { tenantId: actor.tenantId, type: 'agent', id: actor.principalId }));
  }
  if (!access.space.reviewRequired || access.effectiveRole === 'reviewer' || access.effectiveRole === 'admin') return true;
  const own = doc.trashedByType === 'user' && doc.trashedBy === actor.principalId;
  return own && Date.now() - doc.archivedAt!.getTime() <= UNDO_WINDOW_MS;
}

/** Deleted before versions remembered what they were: worked out from the record, as restoring did then. */
async function markOldDelete(tx: DbTransaction, doc: DocumentRow): Promise<void> {
  let from: string | null = null;
  let versionId: string | null = null;
  if (doc.kind === 'file') {
    const ver = doc.sourceDeletedAt === null ? await versionToRestore(tx, doc) : null;
    if (ver && ver.withdrawnFrom === null) {
      versionId = ver.id;
      from = ver.noText ? 'stored' : ver.extractedKey === null ? 'extracting' : 'indexed';
    }
  } else if (doc.latestVersionId) {
    const [last] = await tx
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(and(eq(auditEvents.tenantId, doc.tenantId), eq(auditEvents.type, 'page.archived'), eq(auditEvents.subjectId, doc.id)))
      .orderBy(desc(auditEvents.createdAt))
      .limit(1);
    if ((last?.payload as { latestApproved?: boolean } | undefined)?.latestApproved) {
      versionId = doc.latestVersionId;
      from = 'indexed';
    }
  }
  if (!versionId) return;
  await tx
    .update(versions)
    .set({ withdrawnFrom: from })
    .where(and(eq(versions.tenantId, doc.tenantId), eq(versions.id, versionId), eq(versions.status, 'withdrawn'), isNull(versions.withdrawnFrom)));
}

/**
 * `GET /trash?q=`: what was deleted from the spaces the person can edit, newest first, one row per delete. In the Inbox
 * only their own, admins included.
 */
export async function listTrash(actor: Actor, query: unknown): Promise<TrashResponse> {
  const q = (query as { q?: unknown } | undefined)?.q;
  const search = typeof q === 'string' ? q.trim().slice(0, 200) : '';
  return withTenantTx(actor.tenantId, async (tx) => {
    const own: string[] = [];
    const shared: string[] = [];
    for (const s of await readableSpaces(tx, actor)) {
      const { effectiveRole } = await requireSpaceRole(tx, actor, s.id, 'viewer');
      if (effectiveRole !== 'viewer') (s.kind === 'inbox' ? own : shared).push(s.id);
    }
    const places = [
      ...(shared.length ? [inArray(documents.spaceId, shared)] : []),
      ...(own.length ? [and(inArray(documents.spaceId, own), eq(documents.createdByType, actor.principalType), eq(documents.createdBy, actor.principalId))] : []),
    ];
    if (places.length === 0) return { items: [], more: false };

    const folder = alias(documents, 'folder');
    const other = alias(documents, 'other');
    const rows = await tx
      .select({
        doc: documents,
        spaceName: spaces.name,
        folder: folder.title,
        itemsInside: sql<number>`(${tx.select({ n: sql`count(*)::int` }).from(other).where(and(eq(other.tenantId, documents.tenantId), eq(other.trashId, documents.id), ne(other.id, documents.id), isNotNull(other.archivedAt)))})`,
      })
      .from(documents)
      .innerJoin(spaces, and(eq(spaces.tenantId, documents.tenantId), eq(spaces.id, documents.spaceId)))
      .leftJoin(folder, and(eq(folder.tenantId, documents.tenantId), eq(folder.id, documents.parentId), eq(folder.spaceId, documents.spaceId)))
      .where(
        and(
          eq(documents.tenantId, actor.tenantId),
          isNotNull(documents.archivedAt),
          or(isNull(documents.trashId), eq(documents.trashId, documents.id)),
          or(...places),
          search ? sql`strpos(lower(${documents.title}), lower(${search})) > 0` : undefined
        )
      )
      .orderBy(desc(documents.archivedAt), desc(documents.id))
      .limit(TRASH_PAGE + 1);

    const items = rows.slice(0, TRASH_PAGE);
    const by = items.flatMap(({ doc: d }) => (d.trashedBy && d.trashedByType ? [{ type: d.trashedByType as 'user' | 'agent', id: d.trashedBy }] : []));
    const names = await resolveActorNames(tx, actor.tenantId, by);
    return {
      more: rows.length > TRASH_PAGE,
      items: items.map(({ doc: d, ...r }) => ({
        id: d.id,
        kind: d.kind,
        title: d.title,
        icon: d.icon,
        spaceId: d.spaceId,
        spaceName: r.spaceName,
        folder: r.folder,
        deletedAt: d.archivedAt!.toISOString(),
        deletedBy: names.get(`${d.trashedByType}:${d.trashedBy}`) ?? null,
        itemsInside: r.itemsInside,
      })),
    };
  });
}
