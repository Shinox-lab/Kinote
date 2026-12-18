import { and, eq } from 'drizzle-orm';
import { withTenantTx, exports, tenants, users, enqueueJob, NonRetryableError, type Job } from '@kinote/db';
import { EXPORT_TTL_DAYS, type DrawingElement } from '@kinote/contracts';
import { buildExport } from '@kinote/core';
import { trySend, type Mailer, type ObjectStorage } from '@kinote/shared';

/** How often a running build proves it is alive. */
export const HEARTBEAT_MS = 30_000;
/** A build whose heartbeat is older than this is dead (its worker stopped). */
export const DEAD_AFTER_MS = 90_000;
/** How long the watchdog waits before it looks again. */
export const RECHECK_MS = 60_000;
/** Builds tried before the export is given up. */
export const MAX_BUILD_ATTEMPTS = 3;
export const FAILED_THREE_TIMES = 'The export failed three times. Start a new one.';

/** What a build needs from the worker. */
export interface BuildDeps {
  storage: ObjectStorage;
  mailer?: Mailer;
  /** Absent: every drawing exports as .excalidraw only. */
  renderDrawingSvg?: (elements: DrawingElement[]) => Promise<string | null>;
}

const log = { error: (obj: object, msg: string) => console.error(`[worker] export: ${msg}`, obj) };

/** The build this process is running, if any: at most one at a time. */
let current: Promise<void> | null = null;

/** Resolves when this process's build (if any) has ended (tests, shutdown). */
export function waitForBuild(): Promise<void> {
  return current ?? Promise.resolve();
}

export function exportIdOf(job: Job): string {
  const payload = job.payload as { exportId?: unknown };
  if (typeof payload?.exportId !== 'string') throw new NonRetryableError(`${job.queue} job has no exportId`);
  return payload.exportId;
}

async function loadExport(tenantId: string, exportId: string) {
  const [row] = await withTenantTx(tenantId, (tx) =>
    tx.select().from(exports).where(and(eq(exports.tenantId, tenantId), eq(exports.id, exportId)))
  );
  return row;
}

/**
 * Starts the export's next build attempt beside the job loop, unless this
 * process is already building one ('busy'). Takes the attempt (attempts + 1,
 * running, heartbeat now) before the build starts, so the build knows its
 * number and every write it makes is guarded by it.
 */
export async function startBuild(tenantId: string, exportId: string, deps: BuildDeps): Promise<'started' | 'busy'> {
  if (current) return 'busy';
  let release!: () => void;
  current = new Promise<void>((resolve) => (release = resolve));
  try {
    const [taken] = await withTenantTx(tenantId, async (tx) => {
      const [row] = await tx.select({ attempts: exports.attempts }).from(exports).where(and(eq(exports.tenantId, tenantId), eq(exports.id, exportId)));
      if (!row) return [];
      return tx
        .update(exports)
        .set({ attempts: row.attempts + 1, status: 'running', heartbeatAt: new Date(), error: null })
        .where(and(eq(exports.tenantId, tenantId), eq(exports.id, exportId), eq(exports.attempts, row.attempts)))
        .returning({ attempts: exports.attempts });
    });
    if (!taken) {
      current = null;
      release();
      return 'busy';
    }
    void runBuild(tenantId, exportId, taken.attempts, deps).finally(() => {
      current = null;
      release();
    });
    return 'started';
  } catch (err) {
    current = null;
    release();
    throw err;
  }
}

/**
 * One build attempt: streams the zip into storage, keeps the heartbeat fresh,
 * and on success marks the export ready (only if it is still this attempt's),
 * schedules its expiry and emails the requester. A stale attempt deletes its
 * own zip. On failure the heartbeat is cleared so the next watchdog retries.
 * Never throws.
 */
export async function runBuild(tenantId: string, exportId: string, attempt: number, deps: BuildDeps): Promise<void> {
  const mine = and(eq(exports.tenantId, tenantId), eq(exports.id, exportId), eq(exports.attempts, attempt));
  const beat = (progress?: { done: number; total: number }) =>
    withTenantTx(tenantId, (tx) =>
      tx
        .update(exports)
        .set({ heartbeatAt: new Date(), ...(progress ? { progressDone: progress.done, progressTotal: progress.total } : {}) })
        .where(and(mine, eq(exports.status, 'running')))
    );
  const timer = setInterval(() => void beat().catch((err: unknown) => log.error({ err, exportId }, 'heartbeat failed')), HEARTBEAT_MS);
  timer.unref?.();
  try {
    const row = await loadExport(tenantId, exportId);
    if (!row) return;
    const now = new Date();
    const result = await buildExport({
      tenantId,
      exportId,
      adminUserId: row.requestedBy,
      storage: deps.storage,
      renderDrawingSvg: deps.renderDrawingSvg ?? (async () => null),
      onProgress: (done, total) => beat({ done, total }).then(() => undefined),
      now,
    });
    const finishedAt = new Date();
    const expiresAt = new Date(finishedAt.getTime() + EXPORT_TTL_DAYS * 24 * 3600 * 1000);
    const marked = await withTenantTx(tenantId, async (tx) => {
      const done = await tx
        .update(exports)
        .set({ status: 'ready', objectKey: result.objectKey, sizeBytes: result.sizeBytes, finishedAt, expiresAt, heartbeatAt: null })
        .where(and(mine, eq(exports.status, 'running')))
        .returning({ id: exports.id });
      if (done.length === 0) return false;
      await enqueueJob(tx, { tenantId, queue: 'export.expire', idempotencyKey: `export-expire:${exportId}`, payload: { exportId }, runAt: expiresAt });
      return true;
    });
    if (!marked) {
      // A newer attempt owns the export: this zip is nobody's.
      await deps.storage.delete(tenantId, result.objectKey).catch(() => undefined);
      return;
    }
    if (deps.mailer) await sendReadyMail(tenantId, row.requestedBy, deps.mailer);
  } catch (err) {
    log.error({ err, exportId, attempt }, 'build failed');
    await withTenantTx(tenantId, (tx) =>
      tx.update(exports).set({ heartbeatAt: null, error: err instanceof Error ? err.message.slice(0, 500) : String(err) }).where(and(mine, eq(exports.status, 'running')))
    ).catch((e: unknown) => log.error({ err: e, exportId }, 'recording the failure failed'));
  } finally {
    clearInterval(timer);
  }
}

async function sendReadyMail(tenantId: string, userId: string, mailer: Mailer) {
  const [who] = await withTenantTx(tenantId, (tx) =>
    tx
      .select({ email: users.email, workspace: tenants.name, slug: tenants.slug })
      .from(users)
      .innerJoin(tenants, eq(tenants.id, tenantId))
      .where(eq(users.id, userId))
  );
  if (!who) return;
  await trySend(
    mailer,
    {
      to: who.email,
      subject: 'Your Kinote export is ready',
      text: `Your export of ${who.workspace} is ready. Download it from workspace settings within ${EXPORT_TTL_DAYS} days: ${mailer.publicUrl}/w/${encodeURIComponent(who.slug)}/admin/workspace`,
    },
    log
  );
}

/**
 * The `export.build` watchdog. Returns 'recheck' when the job should run
 * again in RECHECK_MS, 'done' when the export needs nothing more.
 */
export async function watchExport(job: Job, now: Date, deps: BuildDeps): Promise<'recheck' | 'done'> {
  const exportId = exportIdOf(job);
  const row = await loadExport(job.tenantId, exportId);
  if (!row || row.status === 'ready' || row.status === 'failed' || row.status === 'expired') return 'done';
  if (row.heartbeatAt && now.getTime() - row.heartbeatAt.getTime() < DEAD_AFTER_MS) return 'recheck';
  if (row.attempts >= MAX_BUILD_ATTEMPTS) {
    await withTenantTx(job.tenantId, (tx) =>
      tx
        .update(exports)
        .set({ status: 'failed', error: FAILED_THREE_TIMES, heartbeatAt: null, finishedAt: now })
        .where(and(eq(exports.tenantId, job.tenantId), eq(exports.id, exportId), eq(exports.attempts, row.attempts)))
    );
    return 'done';
  }
  await startBuild(job.tenantId, exportId, deps);
  return 'recheck';
}

/** The `export.expire` run: deletes a ready export's zip once its link has lapsed. */
export async function expireExport(job: Job, now: Date, storage: ObjectStorage): Promise<void> {
  const exportId = exportIdOf(job);
  const row = await loadExport(job.tenantId, exportId);
  if (!row || row.status !== 'ready' || !row.expiresAt || row.expiresAt.getTime() > now.getTime()) return;
  if (row.objectKey) {
    try {
      await storage.delete(job.tenantId, row.objectKey);
    } catch (err) {
      if (!/not found/i.test(err instanceof Error ? err.message : String(err))) throw err;
    }
  }
  await withTenantTx(job.tenantId, (tx) =>
    tx
      .update(exports)
      .set({ status: 'expired', objectKey: null })
      .where(and(eq(exports.tenantId, job.tenantId), eq(exports.id, exportId), eq(exports.status, 'ready')))
  );
}
