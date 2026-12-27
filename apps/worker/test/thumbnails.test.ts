import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDb, jobs, rowsOf, versions, withTenantTx } from '@kinote/db';
import { createTestDb, type TestDb } from '@kinote/db/testing';
import { InMemoryObjectStorage } from '@kinote/shared';
import { FakeExtractor, UnavailableExtractor, type ThumbnailInput } from '@kinote/core';
import { seedFileDocument, uploadFixtureFile, type FileSeed } from '../../../packages/core/test/fixtures/fileSeed.js';
import { runPendingJobsForTenant } from '../src/runner.js';
import { handlers } from '../src/registry.js';
import { runThumbnailSweep } from '../src/thumbnailSweep.js';

let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
beforeEach(() => testDb.reset());

const only = { 'file.thumbnail': handlers['file.thumbnail']!, 'file.extract': { run: async () => undefined } };
const all = (tenantId: string) => withTenantTx(tenantId, (tx) => tx.select().from(versions).where(eq(versions.tenantId, tenantId)).orderBy(versions.createdAt));
const log = { error: () => {} };

describe('the file.thumbnail job', () => {
  it('makes them after an upload', async () => {
    const storage = new InMemoryObjectStorage();
    const seed = await seedFileDocument();
    await uploadFixtureFile(seed, storage, 'a.pdf', '%PDF-1.7\nFAKE-EXTRACT\nx');
    await runPendingJobsForTenant(seed.tenantId, { handlers: only, storage, extractor: new FakeExtractor() });
    expect((await all(seed.tenantId)).map((v) => v.thumbnail)).toEqual(['ready']);
  });

  it('given up on, leaves the file as it is and the sweep to try again', async () => {
    const storage = new InMemoryObjectStorage();
    const seed = await seedFileDocument();
    await uploadFixtureFile(seed, storage, 'a.pdf', '%PDF-1.7\nFAKE-EXTRACT\nx');
    let t = Date.now();
    for (let i = 0; i < 8; i++, t += 3_600_000) {
      await runPendingJobsForTenant(seed.tenantId, { handlers: only, storage, extractor: new UnavailableExtractor(), clock: () => new Date(t) });
    }
    const [job] = await withTenantTx(seed.tenantId, (tx) => tx.select().from(jobs).where(eq(jobs.queue, 'file.thumbnail')));
    expect(job!.status).toBe('dead_letter');
    expect(await all(seed.tenantId)).toMatchObject([{ thumbnail: null, status: 'extracting', error: null }]);
  });
});

describe('small pictures of files from before Kinote made them', () => {
  /** Versions as an earlier release left them: nothing tried, no job, the first the oldest. */
  async function old(seed: FileSeed, storage: InMemoryObjectStorage, count: number, fromHoursAgo: number, content = '%PDF-1.7\nFAKE-EXTRACT\nx') {
    for (let i = 0; i < count; i++) {
      const v = await uploadFixtureFile(seed, storage, 'a.pdf', `${content}${i}`);
      await withTenantTx(seed.tenantId, (tx) => tx.update(versions).set({ createdAt: sql`now() - make_interval(hours => ${fromHoursAgo - i})` }).where(eq(versions.id, v.id)));
    }
    await withTenantTx(seed.tenantId, (tx) => tx.delete(jobs).where(eq(jobs.tenantId, seed.tenantId)));
  }

  it('come five at a time, the newest of every workspace first', async () => {
    const storage = new InMemoryObjectStorage();
    const mine = await seedFileDocument();
    const theirs = await seedFileDocument();
    await old(mine, storage, 4, 100);
    await old(theirs, storage, 3, 50);
    const deps = { storage, extractor: new FakeExtractor(), log };
    expect(await runThumbnailSweep(deps)).toBe(5);
    expect((await all(theirs.tenantId)).map((v) => v.thumbnail)).toEqual(['ready', 'ready', 'ready']);
    expect((await all(mine.tenantId)).map((v) => v.thumbnail)).toEqual([null, null, 'ready', 'ready']);
    expect(await runThumbnailSweep(deps)).toBe(2);
    expect(await runThumbnailSweep(deps)).toBe(0);
  });

  it('leave a file just uploaded to its own job, and stop at once while the extractor is away', async () => {
    const storage = new InMemoryObjectStorage();
    const seed = await seedFileDocument();
    await uploadFixtureFile(seed, storage, 'a.pdf', '%PDF-1.7\nFAKE-EXTRACT\nx');
    expect(await runThumbnailSweep({ storage, extractor: new FakeExtractor(), log })).toBe(0);

    await old(seed, storage, 3, 50);
    let asked = 0;
    class Away extends UnavailableExtractor {
      override async thumbnails(..._: [ThumbnailInput?]) {
        asked++;
        return super.thumbnails();
      }
    }
    expect(await runThumbnailSweep({ storage, extractor: new Away(), log })).toBe(0);
    expect(asked).toBe(1);
    expect((await all(seed.tenantId)).every((v) => v.thumbnail === null)).toBe(true);
  });

  it('are found by a function that is for the app alone', async () => {
    const [row] = rowsOf<{ acl: string }>(await getDb().execute(sql`SELECT proacl::text AS acl FROM pg_proc WHERE proname = 'versions_without_thumbnail'`));
    expect(row!.acl).toContain('kinote_app');
    expect(row!.acl).not.toMatch(/[{,]=X/);
  });
});
