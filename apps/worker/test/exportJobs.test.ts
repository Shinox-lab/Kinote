import { describe, test, expect, afterEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { enqueueJob, exports, jobs, withTenantTx } from '@kinote/db';
import { InMemoryObjectStorage, MemoryMailer } from '@kinote/shared';
import { buildTestApp, bootstrapTenant, useTestDb } from '../../api/test/support/testkit.js';
import { runPendingJobsForTenant, type RunnerOptions } from '../src/runner.js';
import { runBuild, startBuild, waitForBuild } from '../src/export/run.js';
import { handlers } from '../src/registry.js';
import { Readable } from 'node:stream';

const ADMIN_EMAIL = 'owner@acme.test';

/** Workspace exports in the worker: the watchdog job, the build beside the loop, expiry and the email. */
describe('export jobs', () => {
  const app = buildTestApp({ storage: new InMemoryObjectStorage() });
  useTestDb();
  afterEach(async () => {
    await waitForBuild();
  });

  async function world() {
    const { tenant, owner } = await bootstrapTenant(app, { name: 'Acme Co', slug: 'acme-co', email: ADMIN_EMAIL });
    const [row] = await withTenantTx(tenant.id, (tx) => tx.insert(exports).values({ tenantId: tenant.id, requestedBy: owner.userId }).returning());
    await withTenantTx(tenant.id, (tx) =>
      enqueueJob(tx, { tenantId: tenant.id, queue: 'export.build', idempotencyKey: `export:${row!.id}`, payload: { exportId: row!.id } })
    );
    const storage = new InMemoryObjectStorage();
    const mailer = new MemoryMailer();
    const opts = (o: Partial<RunnerOptions> = {}): RunnerOptions => ({
      storage,
      mailer,
      renderDrawingSvg: async () => null,
      ...o,
    });
    const load = async () => (await withTenantTx(tenant.id, (tx) => tx.select().from(exports).where(eq(exports.id, row!.id))))[0]!;
    const set = (v: Partial<typeof exports.$inferInsert>) => withTenantTx(tenant.id, (tx) => tx.update(exports).set(v).where(eq(exports.id, row!.id)));
    const job = async (queue: string) =>
      (await withTenantTx(tenant.id, (tx) => tx.select().from(jobs).where(and(eq(jobs.tenantId, tenant.id), eq(jobs.queue, queue)))))[0];
    return { tenant, owner, exportId: row!.id, storage, mailer, opts, load, set, job };
  }

  /** Runs due jobs at `at`, then waits for a build that the watchdog started. */
  async function tick(w: Awaited<ReturnType<typeof world>>, at = new Date(), o: Partial<RunnerOptions> = {}) {
    const processed = await runPendingJobsForTenant(w.tenant.id, w.opts({ now: at, ...o }));
    await waitForBuild();
    return processed;
  }

  test('first run starts a build, which ends ready with a zip in storage and one mail', async () => {
    const w = await world();
    await tick(w);
    const row = await w.load();
    expect(row).toMatchObject({ status: 'ready', attempts: 1, error: null });
    expect(row.objectKey).toBe(`${w.tenant.id}/exports/${w.exportId}/1.zip`);
    expect(row.expiresAt!.getTime() - row.finishedAt!.getTime()).toBe(7 * 24 * 3600 * 1000);
    const { bytes } = await w.storage.get(w.tenant.id, row.objectKey!);
    expect(bytes.byteLength).toBe(row.sizeBytes);
    expect(w.mailer.sent).toHaveLength(1);
    const mail = w.mailer.sent[0]!;
    expect(mail).toMatchObject({ to: ADMIN_EMAIL, kind: 'account', subject: 'Your export of Acme Co is ready' });
    for (const part of [mail.text, mail.html]) expect(part).toContain('https://wiki.example/w/acme-co/admin/workspace');
    expect(mail.text).toContain('7 days');
    expect(await w.job('export.expire')).toMatchObject({ status: 'queued', runAt: row.expiresAt });
  });

  test('a fresh heartbeat makes the watchdog wait', async () => {
    const w = await world();
    const now = new Date();
    await w.set({ status: 'running', attempts: 1, heartbeatAt: new Date(now.getTime() - 10_000) });
    await tick(w, now);
    expect(await w.load()).toMatchObject({ status: 'running', attempts: 1 });
    const job = await w.job('export.build');
    expect(job).toMatchObject({ status: 'queued' });
    expect(job!.runAt.getTime()).toBe(now.getTime() + 60_000);
    expect(w.mailer.sent).toHaveLength(0);
  });

  test('a stale heartbeat restarts the build and increments attempts', async () => {
    const w = await world();
    const now = new Date();
    await w.set({ status: 'running', attempts: 1, heartbeatAt: new Date(now.getTime() - 91_000) });
    await tick(w, now);
    expect(await w.load()).toMatchObject({ status: 'ready', attempts: 2 });
  });

  test('three failed attempts mark it failed', async () => {
    const w = await world();
    await w.set({ status: 'running', attempts: 3, heartbeatAt: null });
    await tick(w);
    expect(await w.load()).toMatchObject({ status: 'failed', error: 'The export failed three times. Start a new one.' });
    expect(w.mailer.sent).toHaveLength(0);
  });

  test('a failing build clears its heartbeat so the next watchdog restarts it', async () => {
    const w = await world();
    const now = new Date();
    await tick(w, now, { renderDrawingSvg: async () => null, storage: new BrokenStorage() });
    const row = await w.load();
    expect(row).toMatchObject({ status: 'running', attempts: 1, heartbeatAt: null });
    await tick(w, new Date(now.getTime() + 61_000));
    expect(await w.load()).toMatchObject({ status: 'ready', attempts: 2 });
  });

  test('a stale build cannot mark a newer attempt ready', async () => {
    const w = await world();
    await w.set({ status: 'running', attempts: 2, heartbeatAt: new Date() });
    await runBuild(w.tenant.id, w.exportId, 1, w.opts() as never);
    const row = await w.load();
    expect(row).toMatchObject({ status: 'running', attempts: 2, objectKey: null });
    await expect(w.storage.get(w.tenant.id, `${w.tenant.id}/exports/${w.exportId}/1.zip`)).rejects.toThrow();
    expect(w.mailer.sent).toHaveLength(0);
  });

  test("a stale attempt that finishes after a newer one leaves the newer zip in place", async () => {
    const w = await world();
    await w.set({ status: 'running', attempts: 2, heartbeatAt: new Date() });
    await runBuild(w.tenant.id, w.exportId, 2, w.opts() as never);
    const ready = await w.load();
    expect(ready).toMatchObject({ status: 'ready', attempts: 2 });
    // Attempt 1 wakes up and finishes late.
    await runBuild(w.tenant.id, w.exportId, 1, w.opts() as never);
    const after = await w.load();
    expect(after).toMatchObject({ status: 'ready', objectKey: ready.objectKey, sizeBytes: ready.sizeBytes });
    const { bytes } = await w.storage.get(w.tenant.id, after.objectKey!);
    expect(bytes.byteLength).toBe(after.sizeBytes);
  });

  test('a build that stops making progress stops its heartbeat and frees the worker', async () => {
    const w = await world();
    // A file whose bytes never arrive.
    await withTenantTx(w.tenant.id, async (tx) => {
      const { documents, versions, spaces } = await import('@kinote/db');
      const [space] = await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.tenantId, w.tenant.id)).limit(1);
      const [doc] = await tx.insert(documents).values({ tenantId: w.tenant.id, spaceId: space!.id, kind: 'file', title: 'stuck', createdByType: 'user', createdBy: w.owner.userId }).returning();
      const [v] = await tx.insert(versions).values({ tenantId: w.tenant.id, documentId: doc!.id, number: 1, title: 'stuck', status: 'indexed', contentHash: 'h-stuck', reason: 'upload', createdByType: 'user', createdBy: w.owner.userId, objectKey: `${w.tenant.id}/files/stuck`, fileName: 'stuck.bin', mimeType: 'application/octet-stream', sizeBytes: 1 }).returning();
      await tx.update(documents).set({ latestVersionId: v!.id, publishedVersionId: v!.id }).where(eq(documents.id, doc!.id));
    });
    const hanging = new HangingStorage();
    expect(await startBuild(w.tenant.id, w.exportId, { storage: hanging, timing: { heartbeatMs: 20, stallMs: 150 } })).toBe('started');
    await waitForBuild();
    const stalled = (await w.load()).heartbeatAt!;
    await new Promise((r) => setTimeout(r, 120));
    expect((await w.load()).heartbeatAt).toEqual(stalled);
    // The process is free: the next watchdog can start attempt 2 at once.
    expect(await startBuild(w.tenant.id, w.exportId, { storage: hanging, timing: { heartbeatMs: 20, stallMs: 150 } })).toBe('started');
    hanging.release();
    await waitForBuild();
    expect((await w.load()).attempts).toBe(2);
  });

  test('a dead watchdog job marks the export failed', async () => {
    const w = await world();
    await w.set({ status: 'running', attempts: 1, heartbeatAt: null });
    const job = (await w.job('export.build'))!;
    await handlers['export.build']!.onDeadLetter!(job, 'database down');
    expect(await w.load()).toMatchObject({ status: 'failed', error: 'The export could not be built. Start a new one.' });
  });

  test('expire deletes the zip and marks expired', async () => {
    const w = await world();
    await tick(w);
    const ready = await w.load();
    await tick(w, new Date(ready.expiresAt!.getTime() + 1000));
    expect(await w.load()).toMatchObject({ status: 'expired' });
    await expect(w.storage.get(w.tenant.id, ready.objectKey!)).rejects.toThrow();
  });

  test('expire deletes the zip even when the export row is gone (its requester was deleted)', async () => {
    const w = await world();
    await tick(w);
    const ready = await w.load();
    await withTenantTx(w.tenant.id, (tx) => tx.delete(exports).where(eq(exports.id, w.exportId)));
    await tick(w, new Date(ready.expiresAt!.getTime() + 1000));
    await expect(w.storage.get(w.tenant.id, ready.objectKey!)).rejects.toThrow();
  });

  test('no mailer configured still ends ready', async () => {
    const w = await world();
    await tick(w, new Date(), { mailer: undefined });
    expect(await w.load()).toMatchObject({ status: 'ready' });
    expect(w.mailer.sent).toHaveLength(0);
  });
});

/** Storage whose uploads always fail. */
class BrokenStorage extends InMemoryObjectStorage {
  override async put(): Promise<never> {
    throw new Error('storage is down');
  }
}

/** Storage whose file reads never deliver a byte (until released); uploads work. */
class HangingStorage extends InMemoryObjectStorage {
  private streams: Readable[] = [];
  override async getStream(tenantId: string, objectKey: string) {
    if (!objectKey.endsWith('/files/stuck')) return super.getStream(tenantId, objectKey);
    const stream = new Readable({ read() {} });
    this.streams.push(stream);
    return { stream, mimeType: 'application/octet-stream', sizeBytes: 1 };
  }
  release() {
    for (const s of this.streams) s.push(null);
  }
}
