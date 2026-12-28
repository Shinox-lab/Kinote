import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  withTenantTx,
  tenants,
  users,
  memberships,
  groups,
  agents,
  spaces,
  documents,
  pages,
  versions,
  collections,
  type DbTransaction,
} from '@kinote/db';
import type { FieldDef } from '@kinote/contracts';
import { collectionFieldDefs } from '../collections/fields.js';
import { PathAllocator, safeName } from './paths.js';

/** The folder the exporting admin's Inbox items go in. */
export const INBOX_FOLDER = 'My inbox';

/**
 * Whether an Inbox item goes in an admin's export: their own, their agents',
 * and connectors'. Never another member's or another member's agent's (the
 * app lets admins open every Inbox item; the export is stricter on purpose).
 */
export function inboxItemIncluded(
  doc: { createdByType: string; createdBy: string },
  adminUserId: string,
  adminAgentIds: ReadonlySet<string>
): boolean {
  if (doc.createdByType === 'user') return doc.createdBy === adminUserId;
  if (doc.createdByType === 'agent') return adminAgentIds.has(doc.createdBy);
  return doc.createdByType === 'connector';
}

export interface ExportDoc {
  id: string;
  kind: 'page' | 'file';
  spaceId: string;
  parentId: string | null;
  title: string;
  /** The page's `.md` file, or the file itself, in the zip. */
  path: string;
  /** Where its children (and a page's drawings and files) go. */
  folder: string;
  isCollection: boolean;
  createdAt: Date;
  updatedAt: Date;
  authorName: string;
  status: string;
  file?: { objectKey: string; fileName: string; mimeType: string; sizeBytes: number; fromLatest: boolean };
}

export interface ExportPlan {
  workspace: { id: string; name: string; slug: string };
  admin: { id: string; name: string };
  spaces: Array<{ id: string; name: string; folder: string; kind: 'normal' | 'inbox' }>;
  /** In tree order, depth first, space by space. */
  docs: ExportDoc[];
  collections: Map<string, FieldDef[]>;
  members: Array<{ name: string; email: string; role: string }>;
  userNames: Map<string, string>;
  groupNames: Map<string, string>;
  /** One shared allocator: Task 6 claims drawing and CSV paths from it so nothing collides. */
  paths: PathAllocator;
  warnings: Array<{ documentId: string | null; message: string }>;
}

/** The tree's order (see the tree route): position, then title, then id. */
const byTreeOrder = (a: { position: string; title: string; id: string }, b: { position: string; title: string; id: string }) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : a.title.localeCompare(b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** A file name's stem and its extension, made safe. */
export function splitExt(fileName: string): { stem: string; ext: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return { stem: fileName, ext: '' };
  return { stem: fileName.slice(0, dot), ext: safeName(fileName.slice(dot + 1)).replace(/ /g, '') };
}

/**
 * Everything a workspace export holds, and the path of each document in the
 * zip. Reads metadata only (never page content or file bytes), in one
 * transaction: non-archived spaces and documents (an archived document takes
 * its subtree with it), and of the Inbox only what `inboxItemIncluded` allows.
 */
export async function collectWorkspace(tenantId: string, adminUserId: string): Promise<ExportPlan> {
  return withTenantTx(tenantId, (tx) => collect(tx, tenantId, adminUserId));
}

async function collect(tx: DbTransaction, tenantId: string, adminUserId: string): Promise<ExportPlan> {
  const [tenant] = await tx.select({ id: tenants.id, name: tenants.name, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant) throw new Error(`collectWorkspace: no tenant ${tenantId}`);

  const memberRows = await tx
    .select({ id: users.id, name: users.name, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.tenantId, tenantId));
  const userNames = new Map(memberRows.map((m) => [m.id, m.name]));
  const adminName = userNames.get(adminUserId);
  if (adminName === undefined) throw new Error('collectWorkspace: the admin is not a member');
  const groupRows = await tx.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.tenantId, tenantId));
  const agentRows = await tx.select({ id: agents.id, name: agents.name, createdBy: agents.createdBy }).from(agents).where(eq(agents.tenantId, tenantId));
  const agentNames = new Map(agentRows.map((a) => [a.id, a.name]));
  const adminAgentIds = new Set(agentRows.filter((a) => a.createdBy === adminUserId).map((a) => a.id));

  const spaceRows = (
    await tx.select({ id: spaces.id, name: spaces.name, kind: spaces.kind }).from(spaces).where(and(eq(spaces.tenantId, tenantId), isNull(spaces.archivedAt)))
  ).sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'inbox' ? 1 : -1));

  const docRows = await tx
    .select({
      id: documents.id,
      kind: documents.kind,
      spaceId: documents.spaceId,
      parentId: documents.parentId,
      position: documents.position,
      title: documents.title,
      createdAt: documents.createdAt,
      createdByType: documents.createdByType,
      createdBy: documents.createdBy,
      latestVersionId: documents.latestVersionId,
      publishedVersionId: documents.publishedVersionId,
      liveUpdatedAt: pages.liveUpdatedAt,
    })
    .from(documents)
    .leftJoin(pages, and(eq(pages.tenantId, documents.tenantId), eq(pages.documentId, documents.id)))
    .where(and(eq(documents.tenantId, tenantId), isNull(documents.archivedAt)));

  const versionIds = [...new Set(docRows.flatMap((d) => [d.latestVersionId, d.publishedVersionId]).filter((v): v is string => !!v))];
  const versionRows = versionIds.length
    ? await tx
        .select({ id: versions.id, status: versions.status, createdAt: versions.createdAt, objectKey: versions.objectKey, fileName: versions.fileName, mimeType: versions.mimeType, sizeBytes: versions.sizeBytes })
        .from(versions)
        .where(and(eq(versions.tenantId, tenantId), inArray(versions.id, versionIds)))
    : [];
  const versionById = new Map(versionRows.map((v) => [v.id, v]));

  const collectionIds = new Set(
    (await tx.select({ id: collections.documentId }).from(collections).where(eq(collections.tenantId, tenantId))).map((c) => c.id)
  );

  const childrenOf = new Map<string | null, typeof docRows>();
  for (const d of docRows) {
    const key = d.parentId ?? `root:${d.spaceId}`;
    const list = childrenOf.get(key) ?? [];
    list.push(d);
    childrenOf.set(key, list);
  }
  for (const list of childrenOf.values()) list.sort(byTreeOrder);

  const paths = new PathAllocator();
  const warnings: ExportPlan['warnings'] = [];
  const out: ExportDoc[] = [];
  const planSpaces: ExportPlan['spaces'] = [];
  const authorOf = (d: { createdByType: string; createdBy: string }) =>
    d.createdByType === 'user' ? (userNames.get(d.createdBy) ?? 'Former member') : d.createdByType === 'agent' ? (agentNames.get(d.createdBy) ?? 'Agent') : 'Connector';

  const walk = (list: typeof docRows, folder: string, inbox: boolean) => {
    for (const d of list) {
      if (inbox && !inboxItemIncluded(d, adminUserId, adminAgentIds)) continue;
      const base = { id: d.id, spaceId: d.spaceId, parentId: d.parentId, title: d.title, isCollection: collectionIds.has(d.id), createdAt: d.createdAt, authorName: authorOf(d) };
      if (d.kind === 'page') {
        const latest = d.latestVersionId ? versionById.get(d.latestVersionId) : undefined;
        const { path, folder: own } = paths.claimPage(folder, safeName(d.title));
        out.push({ ...base, kind: 'page', path, folder: own, updatedAt: d.liveUpdatedAt ?? d.createdAt, status: latest?.status ?? 'never_indexed' });
        walk(childrenOf.get(d.id) ?? [], own, inbox);
        continue;
      }
      const published = d.publishedVersionId ? versionById.get(d.publishedVersionId) : undefined;
      const latest = d.latestVersionId ? versionById.get(d.latestVersionId) : undefined;
      const version = published ?? latest;
      if (!version?.objectKey) {
        warnings.push({ documentId: d.id, message: `The file "${d.title}" has no stored version and was left out.` });
        continue;
      }
      const { stem, ext } = splitExt(version.fileName ?? d.title);
      const path = paths.claim(folder, safeName(stem), ext);
      out.push({
        ...base,
        kind: 'file',
        path,
        folder,
        updatedAt: version.createdAt,
        status: version.status,
        file: { objectKey: version.objectKey, fileName: version.fileName ?? d.title, mimeType: version.mimeType ?? 'application/octet-stream', sizeBytes: version.sizeBytes ?? 0, fromLatest: !published },
      });
      if (!published) warnings.push({ documentId: d.id, message: `The file "${d.title}" has no published version; its latest version was exported.` });
    }
  };

  for (const s of spaceRows) {
    const inbox = s.kind === 'inbox';
    const folder = paths.claim('', safeName(inbox ? INBOX_FOLDER : s.name), '');
    planSpaces.push({ id: s.id, name: s.name, folder, kind: s.kind });
    walk(childrenOf.get(`root:${s.id}`) ?? [], folder, inbox);
  }

  const collectionFields = new Map<string, FieldDef[]>();
  for (const d of out) if (d.isCollection) collectionFields.set(d.id, await collectionFieldDefs(tx, tenantId, d.id));

  return {
    workspace: tenant,
    admin: { id: adminUserId, name: adminName },
    spaces: planSpaces,
    docs: out,
    collections: collectionFields,
    members: memberRows.map((m) => ({ name: m.name, email: m.email, role: m.role })),
    userNames,
    groupNames: new Map(groupRows.map((g) => [g.id, g.name])),
    paths,
    warnings,
  };
}
