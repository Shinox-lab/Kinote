import type { Readable } from 'node:stream';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { collections, documents, groups, memberships, pages, spaces, users, versions, withTenantTx, type DbTransaction, type DocumentRow } from '@kinote/db';
import { AppError, ContentsIdsRequestSchema, MAX_ZIP_BYTES, MAX_ZIP_FILES, type DrawingElement, type FieldDef, type ZipLink } from '@kinote/contracts';
import {
  collectionFieldDefs,
  contentsZip,
  isTenantAdmin,
  PathAllocator,
  requireSpaceRole,
  safeName,
  splitExt,
  type Actor,
  type ContentsZipPlan,
  type VersionRow,
} from '@kinote/core';
import { signZipToken, verifyZipToken, type BlockLike, type ObjectStorage } from '@kinote/shared';
import { actorForUser } from '../auth/actor.js';
import { encodeHeaderName, nameNow } from './files.js';
import { pickItems } from './contents.js';

type Plan = ContentsZipPlan & { name: string; files: number; bytes: number };
interface Row {
  doc: DocumentRow;
  hasText: boolean | null;
  liveUpdatedAt: Date | null;
}

const tooMuch = (what: string) => new AppError('limit_reached', `That is more than ${what}. Choose less at a time, or export the whole workspace in Settings.`);

/**
 * `POST /contents/zip`: a link, good for a minute, to a zip of up to 200 chosen pages and files with everything inside
 * them. What is too much is said here, before anything is sent.
 */
export async function createZipLink(actor: Actor, input: unknown, secret: string): Promise<ZipLink> {
  const { ids } = ContentsIdsRequestSchema.parse(input);
  const plan = await planZip(actor, ids);
  const token = signZipToken({ tenantId: actor.tenantId, userId: actor.principalId, ids: plan.ids }, secret);
  return { url: `/api/v1/zip/${token}`, name: plan.name, files: plan.files, bytes: plan.bytes };
}

/** `GET /zip/:token`: the zip, made as it is sent. Everything is looked up again for the person the link was made for. */
export async function downloadZip(token: string, secret: string, storage: ObjectStorage, onError: (err: unknown) => void): Promise<{ stream: Readable; headers: Record<string, string> }> {
  const claims = verifyZipToken(token, secret);
  if (!claims) throw new AppError('document_not_found');
  let actor: Actor;
  try {
    actor = await actorForUser(claims.tenantId, claims.userId);
  } catch {
    throw new AppError('document_not_found');
  }
  const plan = await planZip(actor, claims.ids);
  return {
    stream: contentsZip(plan, { tenantId: actor.tenantId, storage, now: new Date(), onError }),
    headers: {
      'content-type': 'application/zip',
      'x-content-type-options': 'nosniff',
      'content-security-policy': 'sandbox',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename*=UTF-8''${encodeHeaderName(plan.name)}`,
    },
  };
}

async function planZip(actor: Actor, ids: string[]): Promise<Plan & { ids: string[] }> {
  return withTenantTx(actor.tenantId, async (tx) => {
    const { tenantId } = actor;
    const picked = (await pickItems(tx, actor, ids)).picked.filter((d) => d.archivedAt === null);
    if (picked.length === 0) throw new AppError('document_not_found');

    const roles = new Map<string, { viewer: boolean; own: boolean }>();
    for (const spaceId of new Set(picked.map((d) => d.spaceId))) {
      const { effectiveRole, space } = await requireSpaceRole(tx, actor, spaceId, 'viewer', { allowArchived: true });
      roles.set(spaceId, { viewer: effectiveRole === 'viewer', own: space.kind === 'inbox' && !isTenantAdmin(actor) });
    }
    const seen = (d: DocumentRow, spaceId: string) =>
      d.spaceId === spaceId && (!roles.get(spaceId)!.own || (d.createdByType === actor.principalType && d.createdBy === actor.principalId));

    // Level by level, giving up as soon as there is too much.
    const inside = new Map<string, Row[]>();
    const top = await rowsWhere(tx, tenantId, 'id', picked.map((d) => d.id));
    let level = top.filter((r) => r.doc.kind === 'page');
    let count = top.length;
    while (level.length > 0) {
      const above = new Map(level.map((r) => [r.doc.id, r.doc.spaceId]));
      const found = (await rowsWhere(tx, tenantId, 'parentId', [...above.keys()])).filter((r) => seen(r.doc, above.get(r.doc.parentId!)!));
      for (const r of found) inside.set(r.doc.parentId!, [...(inside.get(r.doc.parentId!) ?? []), r]);
      count += found.length;
      // Folders do not count as files, but thousands of them are too much all the same.
      if (count > MAX_ZIP_FILES * 4) throw tooMuch(`${MAX_ZIP_FILES} files`);
      level = found.filter((r) => r.doc.kind === 'page');
    }

    const all = [...top, ...[...inside.values()].flat()];
    const versionOf = (d: DocumentRow) => {
      const { viewer } = roles.get(d.spaceId)!;
      return d.kind === 'page' ? (viewer ? d.indexedVersionId : null) : viewer ? d.publishedVersionId : d.latestVersionId;
    };
    const wanted = all.map((r) => versionOf(r.doc)).filter((v): v is string => v !== null);
    const byVersion = new Map<string, VersionRow>(
      wanted.length ? (await tx.select().from(versions).where(and(eq(versions.tenantId, tenantId), inArray(versions.id, wanted)))).map((v) => [v.id, v]) : []
    );
    const isCollection = new Set(
      (await tx.select({ id: collections.documentId }).from(collections).where(and(eq(collections.tenantId, tenantId), inArray(collections.documentId, all.map((r) => r.doc.id))))).map((c) => c.id)
    );

    const paths = new PathAllocator();
    const docs: Plan['docs'] = [];
    const emptyFolders: string[] = [];
    const notIncluded: string[] = [];
    let bytes = 0;
    const walk = (rows: Row[], folder: string) => {
      for (const { doc: d, hasText, liveUpdatedAt } of rows) {
        const ver = byVersion.get(versionOf(d) ?? '');
        const base = { id: d.id, spaceId: d.spaceId, parentId: d.parentId, title: d.title, isCollection: isCollection.has(d.id), createdAt: d.createdAt, authorName: '', status: '' };
        if (d.kind === 'file') {
          const { stem, ext } = splitExt(ver ? nameNow(d, ver) : d.title);
          const path = paths.claim(folder, safeName(stem), ext);
          if (!ver?.objectKey) {
            notIncluded.push(`${path}: not published yet.`);
            continue;
          }
          bytes += ver.sizeBytes ?? 0;
          docs.push({ ...base, kind: 'file', path, folder, updatedAt: ver.createdAt, file: { objectKey: ver.objectKey, fileName: d.title, mimeType: ver.mimeType ?? 'application/octet-stream', sizeBytes: ver.sizeBytes ?? 0, fromLatest: false } });
          continue;
        }
        const own = paths.claimPage(folder, safeName(d.title));
        const children = inside.get(d.id) ?? [];
        // Unknown yet whether it has text: written, at worst with only its title.
        const written = hasText !== false || isCollection.has(d.id) || isCollection.has(d.parentId ?? '');
        if (written && roles.get(d.spaceId)!.viewer && !ver) notIncluded.push(`${own.path}: its text is not published yet.`);
        else if (written) docs.push({ ...base, kind: 'page', ...own, updatedAt: liveUpdatedAt ?? d.createdAt, ...(ver ? { title: ver.title, content: publishedContent(ver) } : {}) });
        else if (children.length === 0) emptyFolders.push(own.folder);
        walk(children, own.folder);
      }
    };
    walk(top, '');
    if (docs.length > MAX_ZIP_FILES) throw tooMuch(`${MAX_ZIP_FILES} files`);
    if (bytes > MAX_ZIP_BYTES) throw tooMuch('1 GB');

    const fields = new Map<string, FieldDef[]>();
    for (const id of isCollection) fields.set(id, await collectionFieldDefs(tx, tenantId, id));
    const people = await tx.select({ id: users.id, name: users.name }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.tenantId, tenantId));
    const teams = await tx.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.tenantId, tenantId));
    return {
      ids: picked.map((d) => d.id),
      name: `${safeName(await zipName(tx, picked))}.zip`,
      files: docs.length,
      bytes,
      docs,
      emptyFolders,
      notIncluded,
      paths,
      collections: fields,
      userNames: new Map(people.map((p) => [p.id, p.name])),
      groupNames: new Map(teams.map((g) => [g.id, g.name])),
    };
  });
}

/** Live pages and files by id or by folder, as the console lists them: pages first, then by name. */
async function rowsWhere(tx: DbTransaction, tenantId: string, column: 'id' | 'parentId', ids: string[]): Promise<Row[]> {
  const rows = await tx
    .select({ doc: documents, hasText: pages.hasText, liveUpdatedAt: pages.liveUpdatedAt })
    .from(documents)
    .leftJoin(pages, and(eq(pages.tenantId, documents.tenantId), eq(pages.documentId, documents.id)))
    .where(and(eq(documents.tenantId, tenantId), inArray(documents[column], ids), isNull(documents.archivedAt)));
  return rows.sort((a, b) => b.doc.kind.localeCompare(a.doc.kind) || a.doc.title.localeCompare(b.doc.title) || a.doc.id.localeCompare(b.doc.id));
}

const publishedContent = (ver: VersionRow) => ({
  blocks: (ver.blocks ?? []) as BlockLike[],
  scenes: (ver.drawings ?? {}) as Record<string, DrawingElement[]>,
  values: new Map(Object.entries((ver.fields ?? {}) as Record<string, unknown>)),
});

/** One item gives the zip its name; several take that of the folder or space they are in. */
async function zipName(tx: DbTransaction, picked: DocumentRow[]): Promise<string> {
  const [first] = picked;
  if (picked.length === 1) return first!.kind === 'page' ? first!.title : splitExt(first!.title).stem;
  if (first!.parentId && picked.every((d) => d.parentId === first!.parentId)) {
    const [folder] = await tx.select({ title: documents.title }).from(documents).where(and(eq(documents.tenantId, first!.tenantId), eq(documents.id, first!.parentId)));
    if (folder) return folder.title;
  }
  if (picked.some((d) => d.spaceId !== first!.spaceId)) return 'Kinote';
  const [space] = await tx.select({ name: spaces.name }).from(spaces).where(and(eq(spaces.tenantId, first!.tenantId), eq(spaces.id, first!.spaceId)));
  return space!.name;
}
