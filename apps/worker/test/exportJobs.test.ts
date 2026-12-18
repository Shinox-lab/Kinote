import { describe, test, expect, afterEach } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { enqueueJob, exports, jobs, withTenantTx } from '@kinote/db';
import { InMemoryObjectStorage, MemoryMailer } from '@kinote/shared';
import { buildTestApp, bootstrapTenant, useTestDb } from '../../api/test/support/testkit.js';
import { runPendingJobsForTenant, type RunnerOptions } from '../src/runner.js';
import { runBuild, waitForBuild } from '../src/export/run.js';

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
    expect(row.objectKey).toBe(`${w.tenant.id}/exports/${w.exportId}.zip`);
    expect(row.expiresAt!.getTime() - row.finishedAt!.getTime()).toBe(7 * 24 * 3600 * 1000);
    const { bytes } = await w.storage.get(w.tenant.id, row.objectKey!);
    expect(bytes.byteLength).toBe(row.sizeBytes);
    expect(w.mailer.sent).toHaveLength(1);
    expect(w.mailer.sent[0]).toMatchObject({ to: ADMIN_EMAIL, subject: 'Your Kinote export is ready' });
    expect(w.mailer.sent[0]!.text).toBe(
      'Your export of Acme Co is ready. Download it from workspace settings within 7 days: https://wiki.example/w/acme-co/admin/workspace'
    );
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
    await expect(w.storage.get(w.tenant.id, `${w.tenant.id}/exports/${w.exportId}.zip`)).rejects.toThrow();
    expect(w.mailer.sent).toHaveLength(0);
  });

  test('expire deletes the zip and marks expired', async () => {
    const w = await world();
    await tick(w);
    const ready = await w.load();
    await tick(w, new Date(ready.expiresAt!.getTime() + 1000));
    expect(await w.load()).toMatchObject({ status: 'expired' });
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
