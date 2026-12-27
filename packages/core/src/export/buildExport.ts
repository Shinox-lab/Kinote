import path from 'node:path';
import type { Readable } from 'node:stream';
import * as Y from 'yjs';
import yazl from 'yazl';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { withTenantTx, pages, pageFieldValues, commentThreads, comments } from '@kinote/db';
import { createServerEditor, flattenBlocks, type BlockLike, type ObjectStorage } from '@kinote/shared';
import { AppError, ExportManifestSchema, EXPORT_FORMAT_VERSION, type DrawingElement, type ExportManifest } from '@kinote/contracts';
import { versionDrawings } from '../drawings.js';
import { collectWorkspace, type ExportDoc, type ExportPlan } from './collect.js';
import { pageToMarkdown, frontMatter, fieldValueForExport, type LinkContext } from './pageMarkdown.js';
import { collectionCsv } from './csv.js';
import { exportReadme } from './readme.js';
import { safeName } from './paths.js';

const editor = createServerEditor();
/** Progress is reported after this many pages and files. */
const PROGRESS_EVERY = 25;
/** Front-matter keys Kinote writes itself: a field with one of these names is written as `<name> (field)`. */
const OWN_KEYS = new Set(['title', 'kinote_id', 'kinote_status', 'created', 'updated', 'author']);

export interface BuildExportOptions {
  tenantId: string;
  exportId: string;
  adminUserId: string;
  storage: ObjectStorage;
  /** SVG markup for a drawing's scene, or null when it cannot be drawn. */
  renderDrawingSvg: (elements: DrawingElement[]) => Promise<string | null>;
  onProgress: (done: number, total: number) => Promise<void>;
  /** Called after every page and file (cheap; for liveness checks). */
  onStep?: () => void;
  /** Where the zip goes, under the tenant's prefix. Default `exports/<exportId>.zip`. */
  objectPath?: string;
  now: Date;
}

/**
 * Builds a workspace's export zip and streams it into the tenant's storage at
 * `exports/<exportId>.zip`. Pages are read one at a time (each in its own
 * short transaction) and files streamed one at a time, so memory stays flat
 * however large the workspace. A file whose stored object is missing is left
 * out with a warning; any other failure rejects (the caller retries).
 */
export async function buildExport(o: BuildExportOptions): Promise<{ objectKey: string; sizeBytes: number; manifest: ExportManifest }> {
  const plan = await collectWorkspace(o.tenantId, o.adminUserId);
  const root = `${safeName(plan.workspace.slug)}-export-${o.now.toISOString().slice(0, 10)}`;
  const zip = new yazl.ZipFile();
  const uploading = o.storage.put(o.tenantId, o.objectPath ?? `exports/${o.exportId}.zip`, zip.outputStream as unknown as Readable, 'application/zip');
  // Surface an upload failure at once instead of after the whole build.
  let uploadError: unknown = null;
  uploading.catch((err: unknown) => (uploadError = err));
  const put: Put = (p, data) => {
    if (uploadError) throw uploadError;
    zip.addBuffer(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), `${root}/${p}`, { mtime: o.now });
  };

  const byId = new Map(plan.docs.map((d) => [d.id, d]));
  const warnings = [...plan.warnings];
  const unresolved: ExportManifest['unresolved_links'] = [];
  const exported: ExportDoc[] = [];
  const rowValues = new Map<string, Record<string, unknown>>();
  const total = plan.docs.length;
  let done = 0;
  const step = async () => {
    done++;
    o.onStep?.();
    if (done % PROGRESS_EVERY === 0) await o.onProgress(done, total);
  };

  for (const doc of plan.docs) {
    if (doc.kind === 'page') {
      put(doc.path, await pageFile(doc, plan, byId, o, put, unresolved, rowValues));
      exported.push(doc);
    } else if (await addFile(zip, `${root}/${doc.path}`, doc, o)) {
      exported.push(doc);
    } else {
      warnings.push({ documentId: doc.id, message: `The file "${doc.title}" could not be read from storage and was left out.` });
    }
    await step();
  }

  putCollections(exported, plan, rowValues, put);

  for (const space of plan.spaces) {
    const threads = await spaceThreads(o.tenantId, exported.filter((d) => d.spaceId === space.id && d.kind === 'page'), plan);
    if (threads.length > 0) put(plan.paths.claim(space.folder, 'comments', 'json'), `${JSON.stringify(threads, null, 2)}\n`);
  }

  const manifest = ExportManifestSchema.parse({
    kinote_export: EXPORT_FORMAT_VERSION,
    exported_at: o.now.toISOString(),
    workspace: plan.workspace,
    exported_by: plan.admin,
    spaces: plan.spaces,
    documents: exported.map((d) => ({
      id: d.id,
      kind: d.kind,
      space_id: d.spaceId,
      parent_id: d.parentId,
      title: d.title,
      path: d.path,
      status: d.status,
      created: d.createdAt.toISOString(),
      updated: d.updatedAt.toISOString(),
      ...(d.file ? { mime_type: d.file.mimeType, size_bytes: d.file.sizeBytes } : {}),
      ...(d.isCollection ? { collection: true as const } : {}),
    })),
    collections: [...plan.collections].map(([id, fields]) => ({
      id,
      fields: fields.map((f) => ({ id: f.id, name: f.name, type: f.type, options: f.options })),
    })),
    members: plan.members,
    unresolved_links: unresolved,
    warnings: warnings.map((w) => ({ document_id: w.documentId, message: w.message })),
  });
  put('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  put('README.md', exportReadme({ workspaceName: plan.workspace.name, exportedAt: o.now, adminName: plan.admin.name }));
  await o.onProgress(total, total);

  zip.end();
  const { objectKey, sizeBytes } = await uploading;
  return { objectKey, sizeBytes, manifest };
}

type Put = (p: string, data: string | Buffer) => void;
/** What writing a page needs of the plan it belongs to. */
export type PagePlan = Pick<ExportPlan, 'paths' | 'userNames' | 'groupNames' | 'collections'>;
/** A page's content: the live document's, or a version's. */
export interface PageContent {
  blocks: BlockLike[];
  scenes: Record<string, DrawingElement[]>;
  /** Raw field values by field id. */
  values: Map<string, unknown>;
}

/** Each exported collection as a CSV beside its page. */
export function putCollections(exported: ExportDoc[], plan: PagePlan, rowValues: Map<string, Record<string, unknown>>, put: Put): void {
  for (const doc of exported) {
    if (!doc.isCollection) continue;
    const fields = plan.collections.get(doc.id) ?? [];
    const rows = exported
      .filter((d) => d.parentId === doc.id && d.kind === 'page')
      .map((d) => ({ title: d.title, path: d.path, values: rowValues.get(d.id) ?? {} }));
    const csvPath = plan.paths.claim(path.posix.dirname(doc.path), safeName(doc.title), 'csv');
    put(csvPath, collectionCsv(fields, rows));
  }
}

/** A page as it is now. */
export async function livePageContent(tenantId: string, pageId: string): Promise<PageContent> {
  const { state, values } = await withTenantTx(tenantId, async (tx) => {
    const [row] = await tx.select({ state: pages.ydocState }).from(pages).where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)));
    const vals = await tx
      .select({ fieldId: pageFieldValues.fieldId, value: pageFieldValues.value })
      .from(pageFieldValues)
      .where(and(eq(pageFieldValues.tenantId, tenantId), eq(pageFieldValues.pageId, pageId)));
    return { state: row?.state ?? null, values: vals };
  });
  const ydoc = new Y.Doc();
  if (state) Y.applyUpdate(ydoc, state);
  const blocks = editor.yDocToBlocks(ydoc, 'document-store') as BlockLike[];
  return { blocks, scenes: versionDrawings(blocks, ydoc) ?? {}, values: new Map(values.map((v) => [v.fieldId, v.value])) };
}

/** One page's `.md` file (front matter and body); writes its drawings beside it. */
async function pageFile(
  doc: ExportDoc,
  plan: ExportPlan,
  byId: Map<string, ExportDoc>,
  o: BuildExportOptions,
  put: Put,
  unresolved: ExportManifest['unresolved_links'],
  rowValues: Map<string, Record<string, unknown>>
): Promise<string> {
  const { fields, body } = await writePage(doc, await livePageContent(o.tenantId, doc.id), { plan, byId, put, unresolved, rowValues, renderDrawingSvg: o.renderDrawingSvg });
  const meta: Record<string, unknown> = {
    title: doc.title,
    kinote_id: doc.id,
    kinote_status: doc.status,
    created: doc.createdAt.toISOString(),
    updated: doc.updatedAt.toISOString(),
    author: doc.authorName,
  };
  for (const [name, value] of Object.entries(fields)) meta[OWN_KEYS.has(name) ? `${name} (field)` : name] = value;
  return `${frontMatter(meta)}\n${body}`;
}

/** A page's Markdown body and, for a row of an exported collection, its field values; writes its drawings beside it. */
export async function writePage(
  doc: ExportDoc,
  { blocks, scenes, values }: PageContent,
  w: {
    plan: PagePlan;
    byId: Map<string, ExportDoc>;
    put: Put;
    unresolved: ExportManifest['unresolved_links'];
    rowValues: Map<string, Record<string, unknown>>;
    renderDrawingSvg: BuildExportOptions['renderDrawingSvg'];
  }
): Promise<{ fields: Record<string, unknown>; body: string }> {
  const { plan, byId, put } = w;
  // Drawings first: the body links their SVG only when one could be drawn.
  const drawingPaths = new Map<string, { excalidraw: string; svg: string | null }>();
  const titles = drawingTitles(blocks);
  for (const [drawingId, elements] of Object.entries(scenes)) {
    const base = safeName(titles.get(drawingId) || 'Drawing');
    const excalidraw = plan.paths.claim(doc.folder, base, 'excalidraw');
    put(excalidraw, `${JSON.stringify({ type: 'excalidraw', version: 2, source: 'kinote', elements, appState: {}, files: {} }, null, 2)}\n`);
    const markup = await w.renderDrawingSvg(elements);
    let svg: string | null = null;
    if (markup) {
      svg = plan.paths.claim(doc.folder, path.posix.basename(excalidraw, '.excalidraw'), 'svg');
      put(svg, markup);
    }
    drawingPaths.set(drawingId, { excalidraw, svg });
  }

  const ctx: LinkContext = {
    fromPath: doc.path,
    pathOf: (id) => byId.get(id)?.path,
    titleOf: (id) => byId.get(id)?.title,
    mimeOf: (id) => byId.get(id)?.file?.mimeType,
    userName: (id) => plan.userNames.get(id),
    groupName: (id) => plan.groupNames.get(id),
    drawingPath: (id, ext) => {
      const p = drawingPaths.get(id);
      return (ext === 'svg' ? p?.svg : p?.excalidraw) ?? `${doc.folder}/Drawing.${ext}`;
    },
    hasSvg: (id) => !!drawingPaths.get(id)?.svg,
  };
  const { body, unresolved: missing } = await pageToMarkdown(blocks, ctx);
  for (const m of missing) w.unresolved.push({ from_id: doc.id, target_id: m.targetId, text: m.text });

  const fields: Record<string, unknown> = {};
  const parent = doc.parentId ? byId.get(doc.parentId) : undefined;
  if (parent?.isCollection) {
    // The CSV's form: page fields as titles (the front matter's relative links are relative to the row page).
    const exportedValues: Record<string, unknown> = {};
    for (const field of plan.collections.get(parent.id) ?? []) {
      const raw = values.get(field.id);
      const value = fieldValueForExport(
        field,
        raw,
        { user: (id) => plan.userNames.get(id), pagePath: (id) => byId.get(id)?.path, pageTitle: (id) => byId.get(id)?.title },
        doc.path
      );
      if (value === undefined || (Array.isArray(value) && value.length === 0)) continue;
      exportedValues[field.name] =
        field.type === 'page' && Array.isArray(raw) ? raw.map((id) => byId.get(String(id))?.title).filter((t): t is string => !!t) : value;
      fields[field.name] = value;
    }
    w.rowValues.set(doc.id, exportedValues);
  }
  return { fields, body };
}

/** Each drawing block's title by drawing id (children included). */
function drawingTitles(blocks: BlockLike[], out = new Map<string, string>()): Map<string, string> {
  for (const b of blocks) {
    if (b.type === 'drawing') out.set(String(b.props?.drawingId ?? ''), String(b.props?.title ?? ''));
    if (b.children) drawingTitles(b.children, out);
  }
  return out;
}

/**
 * Adds one file's bytes, streamed, and waits until they are in the zip. False
 * when its object is missing; any other storage error (throttling, a network
 * reset) fails the build, so the watchdog retries instead of shipping a zip
 * with a file silently missing.
 */
async function addFile(zip: yazl.ZipFile, zipPath: string, doc: ExportDoc, o: BuildExportOptions): Promise<boolean> {
  let stream: Readable;
  try {
    ({ stream } = await o.storage.getStream(o.tenantId, doc.file!.objectKey));
  } catch (err) {
    if (err instanceof AppError && err.code === 'document_not_found') return false;
    throw err;
  }
  await new Promise<void>((resolve, reject) => {
    stream.once('end', resolve);
    stream.once('error', reject);
    zip.addReadStream(stream, zipPath, { mtime: doc.updatedAt });
  });
  return true;
}

/** A space's comment threads on exported pages (deleted threads and comments left out), oldest first. */
async function spaceThreads(tenantId: string, spacePages: ExportDoc[], plan: ExportPlan) {
  if (spacePages.length === 0) return [];
  const pathOf = new Map(spacePages.map((d) => [d.id, d.path]));
  return withTenantTx(tenantId, async (tx) => {
    const threads = await tx
      .select({ id: commentThreads.id, pageId: commentThreads.documentId, blockId: commentThreads.blockId, quote: commentThreads.quote, resolvedAt: commentThreads.resolvedAt, createdAt: commentThreads.createdAt })
      .from(commentThreads)
      .where(and(eq(commentThreads.tenantId, tenantId), inArray(commentThreads.documentId, [...pathOf.keys()]), isNull(commentThreads.deletedAt)))
      .orderBy(commentThreads.createdAt);
    if (threads.length === 0) return [];
    const rows = await tx
      .select({ threadId: comments.threadId, authorId: comments.authorId, body: comments.body, createdAt: comments.createdAt })
      .from(comments)
      .where(and(eq(comments.tenantId, tenantId), inArray(comments.threadId, threads.map((t) => t.id)), isNull(comments.deletedAt)))
      .orderBy(comments.createdAt);
    return threads.map((t) => ({
      page_id: t.pageId,
      page_path: pathOf.get(t.pageId),
      block_id: t.blockId,
      quote: t.quote,
      resolved: t.resolvedAt !== null,
      comments: rows
        .filter((c) => c.threadId === t.id)
        .map((c) => ({
          author: plan.userNames.get(c.authorId) ?? 'Former member',
          created_at: c.createdAt.toISOString(),
          text: Array.isArray(c.body) ? flattenBlocks(c.body as BlockLike[]).map((b) => b.text).join('\n') : '',
        })),
    }));
  });
}
