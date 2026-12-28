import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { jobs, versions, withTenantTx } from '@kinote/db';
import { createTestDb, type TestDb } from '@kinote/db/testing';
import { AppError } from '@kinote/contracts';
import { InMemoryObjectStorage } from '@kinote/shared';
import { FakeExtractor, UnavailableExtractor, fileObjectPath, makeThumbnails } from '../src/index.js';
import { seedFileDocument, uploadFixtureFile } from './fixtures/fileSeed.js';

let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
beforeEach(() => testDb.reset());

const stored = (tenantId: string, id: string) =>
  withTenantTx(tenantId, async (tx) => (await tx.select().from(versions).where(eq(versions.id, id)))[0]!);

async function pdf(content: string) {
  const storage = new InMemoryObjectStorage();
  const seed = await seedFileDocument();
  const ver = await uploadFixtureFile(seed, storage, 'a.pdf', `%PDF-1.7\n${content}`);
  return { storage, seed, ver };
}

describe('small pictures of a version', () => {
  it('are kept beside it in both sizes', async () => {
    const { storage, seed, ver } = await pdf('FAKE-EXTRACT\nhello');
    expect(await makeThumbnails({ tenantId: seed.tenantId, versionId: ver.id }, { storage, extractor: new FakeExtractor() })).toBe('ready');
    expect((await stored(seed.tenantId, ver.id)).thumbnail).toBe('ready');
    for (const size of ['thumb-320.webp', 'thumb-640.webp'] as const) {
      const { bytes, mimeType } = await storage.get(seed.tenantId, `${seed.tenantId}/${fileObjectPath(seed.documentId, ver.id, size)}`);
      expect([Buffer.from(bytes.subarray(8, 12)).toString(), mimeType]).toEqual(['WEBP', 'image/webp']);
    }
  });

  it('are "none" when the file gives none, or is not in storage any more, and nothing else about it changes', async () => {
    const { storage, seed, ver } = await pdf('no marker');
    const before = await stored(seed.tenantId, ver.id);
    expect(await makeThumbnails({ tenantId: seed.tenantId, versionId: ver.id }, { storage, extractor: new FakeExtractor() })).toBe('none');
    expect(await stored(seed.tenantId, ver.id)).toEqual({ ...before, thumbnail: 'none' });

    const gone = await pdf('FAKE-EXTRACT\nx');
    await gone.storage.delete(gone.seed.tenantId, gone.ver.objectKey!);
    expect(await makeThumbnails({ tenantId: gone.seed.tenantId, versionId: gone.ver.id }, { storage: gone.storage, extractor: new FakeExtractor() })).toBe('none');
  });

  it('wait while the extractor is away', async () => {
    const { storage, seed, ver } = await pdf('FAKE-EXTRACT\nx');
    const before = await stored(seed.tenantId, ver.id);
    await expect(makeThumbnails({ tenantId: seed.tenantId, versionId: ver.id }, { storage, extractor: new UnavailableExtractor() })).rejects.toThrow(AppError);
    expect(await stored(seed.tenantId, ver.id)).toEqual(before);
    expect(before.thumbnail).toBeNull();
  });

  it('are made once', async () => {
    const { storage, seed, ver } = await pdf('FAKE-EXTRACT\nx');
    const ids = { tenantId: seed.tenantId, versionId: ver.id };
    await makeThumbnails(ids, { storage, extractor: new FakeExtractor() });
    expect(await makeThumbnails(ids, { storage, extractor: new UnavailableExtractor() })).toBe('ready');
  });

  it('are asked for when a picture or a PDF comes in, and never of another file', async () => {
    const { seed, ver } = await pdf('x');
    const asked = (tenantId: string) => withTenantTx(tenantId, (tx) => tx.select().from(jobs).where(and(eq(jobs.tenantId, tenantId), eq(jobs.queue, 'file.thumbnail'))));
    expect((await asked(seed.tenantId)).map((j) => j.payload)).toEqual([{ versionId: ver.id }]);

    const text = await seedFileDocument({ title: 'notes.txt' });
    const note = await uploadFixtureFile(text, new InMemoryObjectStorage(), 'notes.txt', 'words');
    expect(await asked(text.tenantId)).toEqual([]);
    expect((await stored(text.tenantId, note.id)).thumbnail).toBe('none');
  });
});
