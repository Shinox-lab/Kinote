import { PassThrough, type Readable } from 'node:stream';
import yazl from 'yazl';
import type { ObjectStorage } from '@kinote/shared';
import { livePageContent, putCollections, writePage, type PageContent, type PagePlan } from './buildExport.js';
import type { ExportDoc } from './collect.js';
import { frontMatter } from './pageMarkdown.js';

/** What a chosen-items zip holds. A page without `content` is written as it is now. */
export interface ContentsZipPlan extends PagePlan {
  docs: Array<ExportDoc & { content?: PageContent }>;
  /** Paths of folders with nothing in them. */
  emptyFolders: string[];
  /** One line for each thing left out, with why. */
  notIncluded: string[];
}

/** Types already compressed: packing them again costs time and saves nothing. */
const PACKED = /^(image|audio|video)\/|pdf|zip|officedocument|octet-stream/;

/**
 * Streams a zip of the plan's pages (Markdown, titled) and files, made as it is read: one page or file is open at a time,
 * and nothing is stored. A file whose bytes are gone is named in `Not included.txt`; any other failure breaks the
 * stream, so the browser shows a failed download instead of a zip with something silently missing.
 */
export function contentsZip(plan: ContentsZipPlan, o: { tenantId: string; storage: ObjectStorage; now: Date; onError: (err: unknown) => void }): Readable {
  const zip = new yazl.ZipFile();
  const out = new PassThrough();
  const stopped = new Promise<never>((_, reject) => out.once('close', () => reject(new Error('The download stopped.'))));
  stopped.catch(() => undefined);
  (zip.outputStream as unknown as Readable).on('error', (err) => out.destroy(err)).pipe(out);

  const put = (p: string, data: string | Buffer) => zip.addBuffer(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), p, { mtime: o.now });
  const write = async () => {
    const byId = new Map(plan.docs.map((d) => [d.id, d]));
    const rowValues = new Map<string, Record<string, unknown>>();
    const notIncluded = [...plan.notIncluded];
    for (const folder of plan.emptyFolders) zip.addEmptyDirectory(folder, { mtime: o.now });
    for (const doc of plan.docs) {
      if (doc.kind === 'page') {
        const content = doc.content ?? (await livePageContent(o.tenantId, doc.id));
        const { fields, body } = await writePage(doc, content, { plan, byId, put, unresolved: [], rowValues, renderDrawingSvg: async () => null });
        const values = Object.keys(fields).length > 0 ? `${frontMatter(fields)}\n` : '';
        put(doc.path, `${values}# ${doc.title}\n${body.trim() ? `\n${body.trim()}\n` : ''}`);
        continue;
      }
      let stream: Readable;
      try {
        ({ stream } = await o.storage.getStream(o.tenantId, doc.file!.objectKey));
      } catch (err) {
        if ((err as { code?: unknown }).code !== 'document_not_found') throw err;
        notIncluded.push(`${doc.path}: its contents are missing from storage.`);
        continue;
      }
      const read = new Promise<void>((resolve, reject) => stream.once('end', resolve).once('error', reject));
      zip.addReadStream(stream, doc.path, { mtime: doc.updatedAt, compress: !PACKED.test(doc.file!.mimeType) });
      try {
        await Promise.race([read, stopped]);
      } catch (err) {
        stream.destroy();
        throw err;
      }
    }
    putCollections(plan.docs, plan, rowValues, put);
    if (notIncluded.length > 0) put(plan.paths.claim('', 'Not included', 'txt'), `These are not in this zip:\n\n${notIncluded.join('\n')}\n`);
    zip.end();
  };
  write().catch((err) => {
    if (out.destroyed) return;
    o.onError(err);
    out.destroy(err instanceof Error ? err : new Error(String(err)));
  });
  return out;
}
