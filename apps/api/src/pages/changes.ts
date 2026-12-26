import { createHash } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  documentChanges,
  documents,
  partnerAccounts,
  partners,
  versionContributors,
  versions,
  type DbTransaction,
} from '@kinote/db';
import type { VersionRow } from '@kinote/core';

/** How long a cursor can be used; the rows it needs are kept a day longer (`prune_document_changes`). */
export const CHANGES_KEPT_DAYS = 90;
const KEPT_MS = CHANGES_KEPT_DAYS * 24 * 60 * 60 * 1000;

export type ChangeType = (typeof documentChanges.$inferSelect)['type'] | 'listed';
export type ChangedBy = 'this_agent' | 'person' | 'other';

/**
 * Where a reader is. Changes are read in (transaction, id) order and only from transactions older than every one still
 * running, so one that commits late is never passed by.
 */
export interface ChangesCursor {
  /** The spaces it was made for: with others, what it saw is no longer what the reader may see. */
  s: string;
  /** The transaction and row it stands after. */
  x: string;
  i: number;
  /** When that was, in ms: past `CHANGES_KEPT_DAYS` rows after it may be gone. */
  t: number;
  /** Still listing everything: the last document listed. */
  d?: string;
}

export interface DocumentChange {
  type: ChangeType;
  kind: 'page' | 'file';
  documentId: string;
  /** Null for a document the reader cannot see any more, like the rest below. */
  title: string | null;
  parentId: string | null;
  folderId: string | null;
  version: number | null;
  status: VersionRow['status'] | null;
  error: string | null;
  /** Deleted, or gone from the spaces the reader can see. */
  gone: boolean;
  at: Date;
  by: ChangedBy;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Whether a decoded cursor has the shape of ours (it comes back from outside). */
export function isChangesCursor(c: Partial<Record<keyof ChangesCursor, unknown>> | null): c is ChangesCursor {
  return (
    c !== null &&
    typeof c.s === 'string' &&
    typeof c.x === 'string' && /^\d{1,19}$/.test(c.x) &&
    Number.isSafeInteger(c.i) &&
    Number.isSafeInteger(c.t) &&
    (c.d === undefined || (typeof c.d === 'string' && UUID.test(c.d)))
  );
}

/**
 * The next `limit` changes to pages and files in `spaceIds` after `cursor`, or null when it can no longer be
 * followed. Without a cursor: everything there now, as `listed`, and then on from the moment that list was begun.
 * Titles, places and states are as they are now, not as they were at the change.
 */
export async function readChanges(
  tx: DbTransaction,
  o: { tenantId: string; agentId: string; spaceIds: string[]; cursor: ChangesCursor | null; limit: number }
): Promise<{ changes: DocumentChange[]; next: ChangesCursor; hasMore: boolean } | null> {
  const { tenantId, spaceIds, limit } = o;
  const s = createHash('sha256').update([tenantId, ...[...spaceIds].sort()].join()).digest('base64url').slice(0, 16);
  // Read before the rows: every transaction below `oldest` had ended by now, so its rows are all there to see.
  const snapshot = await tx.execute(
    sql`SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS oldest, pg_snapshot_xmax(pg_current_snapshot())::text AS next`
  );
  const { oldest, next } = (snapshot as unknown as { rows: Array<{ oldest: string; next: string }> }).rows[0]!;
  const now = Date.now();
  const cursor = o.cursor ?? { s, x: oldest, i: 0, t: now, d: '00000000-0000-0000-0000-000000000000' };
  // Ahead of the database: it was put back from a backup since.
  if (cursor.s !== s || now - cursor.t > KEPT_MS || BigInt(cursor.x) > BigInt(next)) return null;

  if (cursor.d !== undefined) {
    const docs =
      spaceIds.length === 0
        ? []
        : await tx
            .select({ id: documents.id, kind: documents.kind, versionId: documents.latestVersionId, createdAt: documents.createdAt, actorType: documents.createdByType, actorId: documents.createdBy })
            .from(documents)
            .where(and(eq(documents.tenantId, tenantId), inArray(documents.spaceId, spaceIds), isNull(documents.archivedAt), gt(documents.id, cursor.d)))
            .orderBy(asc(documents.id))
            .limit(limit + 1);
    const page = docs.slice(0, limit);
    const hasMore = docs.length > limit;
    const changes = await describe(tx, o, page.map((d) => ({
      ...d,
      type: 'listed' as const,
      documentId: d.id,
      at: d.createdAt,
      fromSpaceId: null,
      // Who made it counts only until it has a version, whose authors are known.
      ...(d.versionId ? { actorType: null, actorId: null } : {}),
    })));
    const { d: _listed, ...from } = cursor;
    return { changes, next: hasMore ? { ...from, d: page.at(-1)!.id } : from, hasMore };
  }

  const rows =
    spaceIds.length === 0
      ? []
      : await tx
          .select()
          .from(documentChanges)
          .where(
            and(
              eq(documentChanges.tenantId, tenantId),
              sql`(${documentChanges.xid}, ${documentChanges.id}) > (${cursor.x}::xid8, ${cursor.i}::bigint)`,
              sql`${documentChanges.xid} < ${oldest}::xid8`,
              or(inArray(documentChanges.spaceId, spaceIds), inArray(documentChanges.fromSpaceId, spaceIds))
            )
          )
          .orderBy(asc(documentChanges.xid), asc(documentChanges.id))
          .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  if (rows.length > limit) return { changes: await describe(tx, o, page), next: { s, x: last!.xid, i: last!.id, t: Math.min(last!.at.getTime(), now) }, hasMore: true };
  // Read to the end: stand at the oldest running transaction, never behind where the cursor was.
  const behind = BigInt(oldest) < BigInt(cursor.x);
  return { changes: await describe(tx, o, page), next: behind ? { ...cursor, t: now } : { s, x: oldest, i: 0, t: now }, hasMore: false };
}

type Row = Pick<typeof documentChanges.$inferSelect, 'documentId' | 'kind' | 'fromSpaceId' | 'versionId' | 'actorType' | 'actorId' | 'at'> & { type: ChangeType };

/** Fills changes in with what their documents are now, and who made them. */
async function describe(tx: DbTransaction, o: { tenantId: string; agentId: string; spaceIds: string[] }, rows: Row[]): Promise<DocumentChange[]> {
  if (rows.length === 0) return [];
  const { tenantId } = o;
  const readable = new Set(o.spaceIds);
  const ids = [...new Set(rows.map((r) => r.documentId))];
  const found = await tx
    .select({
      id: documents.id, title: documents.title, parentId: documents.parentId, spaceId: documents.spaceId, archivedAt: documents.archivedAt,
      version: versions.number, status: versions.status, error: versions.error,
    })
    .from(documents)
    .leftJoin(versions, and(eq(versions.tenantId, tenantId), eq(versions.id, documents.latestVersionId)))
    .where(and(eq(documents.tenantId, tenantId), inArray(documents.id, ids)));
  const docs = new Map(found.filter((d) => readable.has(d.spaceId)).map((d) => [d.id, d]));

  const [account] = await tx
    .select({ folders: partnerAccounts.folders, serviceUserId: partners.serviceUserId })
    .from(partnerAccounts)
    .innerJoin(partners, eq(partners.id, partnerAccounts.partnerId))
    .where(eq(partnerAccounts.workspaceId, tenantId));
  const folderOf = await foldersOf(tx, tenantId, [...docs.values()], new Set(Object.values(account?.folders ?? {})));

  const versionIds = [...new Set(rows.map((r) => r.versionId).filter((v): v is string => v !== null))];
  const wrote = new Map<string, Array<{ type: string; id: string }>>();
  if (versionIds.length > 0) {
    const authors = await tx
      .select({ versionId: versionContributors.versionId, type: versionContributors.principalType, id: versionContributors.principalId })
      .from(versionContributors)
      .where(and(eq(versionContributors.tenantId, tenantId), inArray(versionContributors.versionId, versionIds)));
    for (const a of authors) wrote.set(a.versionId, [...(wrote.get(a.versionId) ?? []), a]);
  }
  const by = (r: Row): ChangedBy => {
    const actor = r.actorId ? [{ type: r.actorType as string, id: r.actorId }] : [];
    const authors = r.versionId ? (wrote.get(r.versionId) ?? []) : [];
    // An edit is everyone's who wrote the version. Anything else is whoever did it, when that is known.
    const who = r.type === 'edited' ? [...authors, ...actor] : actor.length > 0 ? actor : authors;
    // The partner's own account made the folders: a program, though it is stored as a user.
    if (who.some((p) => p.type === 'user' && p.id !== account?.serviceUserId)) return 'person';
    return who.length > 0 && who.every((p) => p.type === 'agent' && p.id === o.agentId) ? 'this_agent' : 'other';
  };

  return rows.map((r) => {
    const doc = docs.get(r.documentId);
    const base = { kind: r.kind, documentId: r.documentId, at: r.at, by: by(r) };
    if (!doc) return { ...base, type: 'deleted', title: null, parentId: null, folderId: null, version: null, status: null, error: null, gone: true };
    return {
      ...base,
      // From a space the reader cannot see: new to it.
      type: r.type === 'moved' && r.fromSpaceId && !readable.has(r.fromSpaceId) ? 'created' : r.type,
      title: doc.title,
      parentId: doc.parentId,
      folderId: folderOf.get(doc.id) ?? null,
      version: doc.version,
      status: doc.status,
      error: doc.status === 'failed' ? doc.error : null,
      gone: doc.archivedAt !== null,
    };
  });
}

/** The folder each document is in: of a partner's client the nearest of its folders, else the top page above it. */
async function foldersOf(tx: DbTransaction, tenantId: string, docs: Array<{ id: string; parentId: string | null }>, known: Set<string>): Promise<Map<string, string>> {
  const parentOf = new Map(docs.map((d) => [d.id, d.parentId]));
  for (;;) {
    const missing = [...new Set([...parentOf.values()].filter((p): p is string => p !== null && !parentOf.has(p)))];
    if (missing.length === 0) break;
    const rows = await tx.select({ id: documents.id, parentId: documents.parentId }).from(documents).where(and(eq(documents.tenantId, tenantId), inArray(documents.id, missing)));
    for (const id of missing) parentOf.set(id, null);
    for (const r of rows) parentOf.set(r.id, r.parentId);
  }
  const out = new Map<string, string>();
  for (const d of docs) {
    let at = d.parentId;
    // `seen`: a loop of parents would never end.
    for (const seen = new Set([d.id]); at !== null && !seen.has(at); at = parentOf.get(at) ?? null) {
      seen.add(at);
      out.set(d.id, at);
      if (known.has(at)) break;
    }
  }
  return out;
}
