// Scale check for the workspace export (plan Task 10): fills a scratch workspace with 3,000 pages and 2 GB of
// random files, runs buildExport into S3-compatible storage, and prints peak RSS and the time it took (it passes
// when the build adds under 500 MB to the process's RSS). The
// workspace lives in an in-memory database (PGlite, the real migrations), so the dev database is never touched;
// the files go to a scratch bucket this script creates and deletes.
//
//   S3_ENDPOINT=http://127.0.0.1:59002 S3_ACCESS_KEY=… S3_SECRET_KEY=… pnpm tsx scripts/export-load.ts
//
// Optional: EXPORT_LOAD_PAGES (3000), EXPORT_LOAD_FILE_MB (2048), EXPORT_LOAD_FILE_SIZE_MB (10).
import { randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import { DeleteBucketCommand, DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { documents, memberships, pages, spaces, tenants, users, versions, withTenantTx } from '@kinote/db';
import { createTestDb } from '@kinote/db/testing';
import { createServerEditor, S3ObjectStorage } from '@kinote/shared';
import { buildExport } from '@kinote/core';

const PAGES = Number(process.env.EXPORT_LOAD_PAGES ?? 3000);
const FILE_MB = Number(process.env.EXPORT_LOAD_FILE_MB ?? 2048);
const FILE_SIZE_MB = Number(process.env.EXPORT_LOAD_FILE_SIZE_MB ?? 10);
const SPACES = 3;
const RSS_LIMIT_MB = 500;

const endpoint = process.env.S3_ENDPOINT;
const accessKey = process.env.S3_ACCESS_KEY;
const secretKey = process.env.S3_SECRET_KEY;
if (!endpoint || !accessKey || !secretKey) throw new Error('Set S3_ENDPOINT, S3_ACCESS_KEY and S3_SECRET_KEY.');
const bucket = `kinote-export-load-${Date.now().toString(36)}`;
const storage = new S3ObjectStorage({ endpoint, bucket, accessKey, secretKey, region: 'us-east-1', forcePathStyle: true });
const s3 = new S3Client({ endpoint, region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: accessKey, secretAccessKey: secretKey } });

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
const log = (msg: string) => console.log(`[export-load] ${msg}`);

/** `size` random bytes, made 1 MB at a time (never held whole). */
function randomStream(size: number): Readable {
  let left = size;
  return new Readable({
    read() {
      if (left <= 0) return this.push(null);
      const n = Math.min(left, 1024 * 1024);
      left -= n;
      this.push(randomBytes(n));
    },
  });
}

async function emptyAndDeleteBucket() {
  for (;;) {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
    const keys = (listed.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (keys.length === 0) break;
    await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys } }));
  }
  await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
}

async function seed() {
  const tenantId = randomUUID();
  const userId = randomUUID();
  await withTenantTx(tenantId, async (tx) => {
    await tx.insert(tenants).values({ id: tenantId, name: 'Load Co', slug: 'load-co' });
    await tx.insert(users).values({ id: userId, email: `load-${userId}@example.test`, name: 'Lou Load', passwordHash: 'x' });
    await tx.insert(memberships).values({ tenantId, userId, role: 'owner' });
  });
  const editor = createServerEditor();
  const spaceIds: string[] = [];
  for (let s = 0; s < SPACES; s++) {
    const id = randomUUID();
    await withTenantTx(tenantId, (tx) => tx.insert(spaces).values({ id, tenantId, name: `Space ${s + 1}`, slug: `space-${s + 1}`, kind: 'normal', createdBy: userId }));
    spaceIds.push(id);
  }

  // Pages: each space a tree (a page's parent is an earlier page of its space), each body a few paragraphs and a link.
  const pageIds: Array<{ id: string; spaceId: string }> = [];
  const paragraph = 'The quick brown fox jumps over the lazy dog. '.repeat(12);
  for (let i = 0; i < PAGES; i += 100) {
    const batch: Array<{ id: string; spaceId: string; parentId: string | null; state: Buffer }> = [];
    for (let j = i; j < Math.min(i + 100, PAGES); j++) {
      const spaceId = spaceIds[j % SPACES]!;
      const siblings = pageIds.filter((p) => p.spaceId === spaceId);
      const parent = siblings.length > 0 && j % 4 !== 0 ? siblings[Math.floor(Math.random() * siblings.length)]! : null;
      const target = pageIds.length > 0 ? pageIds[Math.floor(Math.random() * pageIds.length)]! : null;
      const id = randomUUID();
      const blocks = [
        { type: 'heading', props: { level: 2 }, content: `Page ${j}` },
        ...Array.from({ length: 6 }, () => ({ type: 'paragraph', content: paragraph })),
        ...(target ? [{ type: 'paragraph', content: [{ type: 'pageLink', props: { documentId: target.id, title: 'Linked' } }] }] : []),
      ];
      const ydoc = editor.blocksToYDoc(blocks as never, 'document-store');
      batch.push({ id, spaceId, parentId: parent?.id ?? null, state: Buffer.from(Y.encodeStateAsUpdate(ydoc)) });
      pageIds.push({ id, spaceId });
    }
    await withTenantTx(tenantId, async (tx) => {
      for (const p of batch) {
        await tx.insert(documents).values({ id: p.id, tenantId, spaceId: p.spaceId, parentId: p.parentId, kind: 'page', title: `Page ${p.id.slice(0, 8)}`, createdByType: 'user', createdBy: userId });
        await tx.insert(pages).values({ documentId: p.id, tenantId, spaceId: p.spaceId, slug: `p-${p.id}`, ydocState: p.state });
      }
    });
  }
  log(`seeded ${PAGES} pages`);

  // Files: FILE_MB in FILE_SIZE_MB pieces, streamed into storage, each beside a random page.
  const fileCount = Math.ceil(FILE_MB / FILE_SIZE_MB);
  for (let f = 0; f < fileCount; f++) {
    const page = pageIds[Math.floor(Math.random() * pageIds.length)]!;
    const documentId = randomUUID();
    const versionId = randomUUID();
    const size = FILE_SIZE_MB * 1024 * 1024;
    const { objectKey, sizeBytes } = await storage.put(tenantId, `files/${versionId}`, randomStream(size), 'application/octet-stream');
    await withTenantTx(tenantId, async (tx) => {
      await tx.insert(documents).values({ id: documentId, tenantId, spaceId: page.spaceId, parentId: page.id, kind: 'file', title: `blob ${f}`, createdByType: 'user', createdBy: userId });
      await tx.insert(versions).values({
        id: versionId, tenantId, documentId, number: 1, title: `blob ${f}`, status: 'indexed', contentHash: `h-${versionId}`,
        reason: 'upload', createdByType: 'user', createdBy: userId, objectKey, fileName: `blob ${f}.bin`,
        mimeType: 'application/octet-stream', sizeBytes,
      });
      await tx.update(documents).set({ latestVersionId: versionId, publishedVersionId: versionId }).where(eqId(documentId));
    });
    if ((f + 1) % 20 === 0) log(`uploaded ${f + 1} of ${fileCount} files`);
  }
  log(`seeded ${fileCount} files (${FILE_MB} MB)`);
  return { tenantId, userId };
}

const eqId = (id: string) => eq(documents.id, id);

async function main() {
  const db = await createTestDb();
  await storage.ensureBucket();
  log(`scratch bucket ${bucket}`);
  try {
    const { tenantId, userId } = await seed();
    global.gc?.();
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 1000);
    const started = Date.now();
    const result = await buildExport({
      tenantId,
      exportId: randomUUID(),
      adminUserId: userId,
      storage,
      renderDrawingSvg: async () => null,
      onProgress: async (done, total) => {
        if (done % 500 === 0 || done === total) log(`progress ${done} of ${total}`);
      },
      now: new Date(),
    });
    peak = Math.max(peak, process.memoryUsage().rss);
    clearInterval(sampler);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    log(`zip ${mb(result.sizeBytes)} MB, ${result.manifest.documents.length} documents, ${result.manifest.warnings.length} warnings`);
    log(`elapsed ${seconds} s; RSS before build ${mb(baseline)} MB, peak ${mb(peak)} MB (+${mb(peak - baseline)} MB)`);
    // The script's own baseline holds the in-memory database, which a worker does not: judge what the build adds.
    if (mb(peak - baseline) >= RSS_LIMIT_MB) {
      log(`FAIL: the build added ${mb(peak - baseline)} MB, not under ${RSS_LIMIT_MB} MB`);
      process.exitCode = 1;
    } else {
      log(`OK: the build added under ${RSS_LIMIT_MB} MB`);
    }
  } finally {
    await emptyAndDeleteBucket().catch((err: unknown) => log(`could not delete ${bucket}: ${String(err)}`));
    await db.pglite.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
