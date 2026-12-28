import { and, eq } from 'drizzle-orm';
import { withTenantTx, versions, storableMessage, NonRetryableError, type Job } from '@kinote/db';
import { AppError, ERROR_SENTENCES } from '@kinote/contracts';
import {
  takePageSnapshot,
  indexVersion,
  reindexDocument,
  extractVersion,
  makeThumbnails,
  buildPageCard,
  extractVersionEntities,
  routeCapture,
  placeFact,
  failCapture,
  prepareCaptureFile,
  routeFileOnlyCapture,
  type EmbeddingProvider,
  type Extractor,
  type RoutingModel,
} from '@kinote/core';
import { enqueueJob } from '@kinote/db';
import type { CollabClient, Mailer, ObjectStorage } from '@kinote/shared';
import type { DrawingElement } from '@kinote/contracts';
import { watchExport, expireExport, failExport, RECHECK_MS } from './export/run.js';

/** Longest `versions.error` stored for a failed version. */
const MAX_VERSION_ERROR_LENGTH = 500;

/** Contract sentences that promise an automatic retry (wrong once a job is dead-lettered). */
const RETRY_SENTENCES = Object.values(ERROR_SENTENCES).filter((s) =>
  s.includes('retry automatically')
);

/**
 * The failure detail for a dead-lettered job's error text: a leading
 * "will retry automatically" contract sentence is dropped in favour of the
 * cause the runner appended (` (cause: ...)`), or kept without the retry
 * promise when there is no cause.
 */
function failureDetail(error: string): string {
  for (const sentence of RETRY_SENTENCES) {
    if (!error.startsWith(sentence)) continue;
    const rest = error.slice(sentence.length);
    const cause = /^ \(cause: ([\s\S]*)\)$/.exec(rest);
    if (cause) return cause[1]!;
    return sentence.split(';')[0]!.trim() + rest;
  }
  return error;
}

/** Every contract sentence: the texts an AppError carries by default. */
const CONTRACT_SENTENCES = Object.values(ERROR_SENTENCES);

/**
 * `versions.error` for a version whose index job dead-lettered after
 * `attempts` attempts. Every viewer of the page can read it, so it carries
 * the failure's detail only when that detail is ours to show: an AppError
 * (`thrown`, or a text that starts with a contract sentence, as
 * `embedding_unavailable` with the provider's cause does). Anything else (a
 * database error quoting SQL, a bug) becomes the generic `internal_error`
 * sentence; the full text stays in `jobs.last_error` for operators.
 */
export function failedVersionError(
  attempts: number,
  error: string,
  thrown?: unknown,
  stage: 'Indexing' | 'Extraction' = 'Indexing'
): string {
  const ours =
    thrown instanceof AppError || CONTRACT_SENTENCES.some((sentence) => error.startsWith(sentence));
  const detail = ours ? failureDetail(error) : ERROR_SENTENCES.internal_error;
  const text = `${stage} failed after ${attempts} attempt${attempts === 1 ? '' : 's'}: ${detail}`;
  return storableMessage(text).slice(0, MAX_VERSION_ERROR_LENGTH);
}

export interface JobContext {
  now: Date;
  embeddingProvider: EmbeddingProvider;
  /** Where file bytes and extracted text live. */
  storage: ObjectStorage;
  /** Reads PDFs, Office files and images (text files are read by the worker itself). */
  extractor: Extractor;
  /** Most characters of text one file may yield. */
  maxExtractedChars: number;
  /** Writes page cards, extracts the entity graph and routes captures. */
  placementModel: RoutingModel;
  /** Changes live pages (routed edits go through collab). */
  collab: CollabClient;
  /** Draws a drawing's scene as SVG for exports (null when it cannot). Absent: no SVGs. */
  renderDrawingSvg?: (elements: DrawingElement[]) => Promise<string | null>;
  /** Sends Kinote's emails; absent when SMTP_URL is not set. */
  mailer?: Mailer;
}

/** How long a capture waits before trying again when another is being routed (R13). */
export const CAPTURE_BUSY_RETRY_MS = 10_000;

/**
 * The routing lease holder for one attempt of a job: a reclaimed job (its
 * lease expired while it still ran) gets a new holder, so it cannot take
 * over the lease the first attempt still holds.
 */
function holderOf(job: Job): string {
  return `job:${job.id}:${job.lockedAt?.toISOString() ?? 'unclaimed'}`;
}

/** Puts a running job back for `delayMs` after `from` (a rerun, not a failure). Default: a routing retry. */
async function requeueLater(job: Job, delayMs = CAPTURE_BUSY_RETRY_MS, from = new Date()) {
  await withTenantTx(job.tenantId, (tx) =>
    enqueueJob(tx, {
      tenantId: job.tenantId,
      queue: job.queue,
      idempotencyKey: job.idempotencyKey,
      payload: job.payload as Record<string, unknown>,
      runAt: new Date(from.getTime() + delayMs),
    })
  );
}

function captureIdOf(job: Job): string {
  const payload = job.payload as { captureId?: unknown };
  if (typeof payload.captureId !== 'string') throw new NonRetryableError('capture.route job without a captureId');
  return payload.captureId;
}

function versionIdOf(job: Job): string {
  const payload = job.payload as { versionId?: unknown };
  if (typeof payload?.versionId !== 'string') throw new NonRetryableError(`${job.queue} job has no versionId`);
  return payload.versionId;
}

/**
 * A queue's handler. `run` must be idempotent: a job can run again after a
 * crash (lease expiry) or a retry. Throw `NonRetryableError` (or an `AppError`
 * below 500) for failures that can never succeed. `onDeadLetter` is called once
 * when the job lands in the dead-letter list.
 */
export interface JobHandler {
  run(job: Job, ctx: JobContext): Promise<void>;
  /**
   * Calls a language model (routing, placement, page cards, entities): each run
   * is one AI action against the workspace's daily allowance. Embedding-only
   * work (indexing, search) is not counted.
   */
  usesAi?: boolean;
  onDeadLetter?(job: Job, error: string, thrown?: unknown): Promise<void>;
}

export const handlers: Record<string, JobHandler> = {
  /** The export watchdog: starts, restarts or gives up the build, which runs beside the job loop (export/run.ts). */
  'export.build': {
    async run(job, ctx) {
      if ((await watchExport(job, ctx.now, ctx)) === 'recheck') await requeueLater(job, RECHECK_MS, ctx.now);
    },
    /** A watchdog that can no longer run leaves nothing to finish the export: end it, so a new one can start. */
    async onDeadLetter(job) {
      await failExport(job);
    },
  },
  /** Deletes a ready export's zip when its 7-day link lapses. */
  'export.expire': {
    async run(job, ctx) {
      await expireExport(job, ctx.now, ctx.storage);
    },
  },
  /**
   * Routes one capture into edits. One capture of a tenant at a time: when
   * another holds the tenant's routing lease the job is put back for
   * CAPTURE_BUSY_RETRY_MS later (a rerun of the same job, not a failure).
   */
  'capture.route': {
    usesAi: true,
    async run(job, ctx) {
      const captureId = captureIdOf(job);
      // A file-only capture (MCP kinote_upload) places its file and makes no page: its text is never needed.
      if (await routeFileOnlyCapture(job.tenantId, captureId, { model: ctx.placementModel, embedder: ctx.embeddingProvider })) return;
      // A capture with a file routes once the file has been read (the upload's own job reads it).
      const file = await prepareCaptureFile(job.tenantId, captureId, ctx.storage);
      if (file.state === 'reading') return requeueLater(job);
      if (file.state === 'failed') return failCapture(job.tenantId, captureId, file.message);
      const result = await routeCapture(
        { tenantId: job.tenantId, captureId, holder: holderOf(job) },
        { model: ctx.placementModel, embedder: ctx.embeddingProvider, collab: ctx.collab, now: ctx.now }
      );
      if (result === 'busy') await requeueLater(job);
    },
    async onDeadLetter(job, error) {
      await failCapture(job.tenantId, captureIdOf(job), failureDetail(error));
    },
  },
  /** Files one fact on the page a person chose; waits for the lease like `capture.route`. */
  'capture.place': {
    usesAi: true,
    async run(job, ctx) {
      const payload = job.payload as { factId?: unknown; documentId?: unknown };
      if (typeof payload.factId !== 'string' || typeof payload.documentId !== 'string') {
        throw new NonRetryableError('capture.place job without a factId and documentId');
      }
      const result = await placeFact(
        { tenantId: job.tenantId, factId: payload.factId, documentId: payload.documentId, holder: holderOf(job) },
        { model: ctx.placementModel, embedder: ctx.embeddingProvider, collab: ctx.collab, now: ctx.now }
      );
      if (result === 'busy') await requeueLater(job);
    },
  },
  /**
   * The page card of an indexed page. No onDeadLetter: a card that cannot be
   * built never changes the version's status; the dead-lettered job is shown
   * to admins and a later index of the page rebuilds it.
   */
  'version.card': {
    usesAi: true,
    async run(job, ctx) {
      const versionId = versionIdOf(job);
      const result = await buildPageCard({ tenantId: job.tenantId, versionId }, ctx.placementModel, ctx.embeddingProvider);
      if (result.outcome === 'skipped') {
        console.warn(`[worker] version.card: version ${versionId} has no card (skipped: ${result.reason})`);
      }
    },
  },
  /** The entity graph of an indexed version; like `version.card`, never touches the version. */
  'version.entities': {
    usesAi: true,
    async run(job, ctx) {
      const versionId = versionIdOf(job);
      const result = await extractVersionEntities(
        { tenantId: job.tenantId, versionId },
        ctx.placementModel,
        ctx.embeddingProvider
      );
      if (result.outcome === 'skipped') {
        console.warn(`[worker] version.entities: version ${versionId} not extracted (skipped: ${result.reason})`);
      }
    },
  },
  /** Small pictures of a picture or a PDF. Given up, the file is as it was: the sweep (thumbnailSweep.ts) tries again. */
  'file.thumbnail': {
    async run(job, ctx) {
      await makeThumbnails({ tenantId: job.tenantId, versionId: versionIdOf(job) }, ctx);
    },
  },
  'file.extract': {
    async run(job, ctx) {
      const payload = job.payload as { versionId?: unknown };
      if (typeof payload?.versionId !== 'string') {
        throw new NonRetryableError('file.extract job has no versionId');
      }
      const result = await extractVersion(
        { tenantId: job.tenantId, versionId: payload.versionId },
        { storage: ctx.storage, extractor: ctx.extractor, maxChars: ctx.maxExtractedChars }
      );
      if (result.outcome === 'skipped') {
        console.warn(
          `[worker] file.extract: version ${payload.versionId} not extracted (skipped: ${result.reason})`
        );
      }
    },
    /**
     * Marks the version `failed` ("Extraction failed after N attempts: <cause>"),
     * only while it is still `extracting`: a version withdrawn, superseded or
     * extracted meanwhile keeps its status. Retry (POST /versions/:id/retry)
     * revives it.
     */
    async onDeadLetter(job, error, thrown) {
      const payload = job.payload as { versionId?: unknown };
      if (typeof payload?.versionId !== 'string') return;
      const versionId = payload.versionId;
      await withTenantTx(job.tenantId, (tx) =>
        tx
          .update(versions)
          .set({
            status: 'failed',
            error: failedVersionError(job.attempts, error, thrown, 'Extraction'),
          })
          .where(
            and(
              eq(versions.tenantId, job.tenantId),
              eq(versions.id, versionId),
              eq(versions.status, 'extracting')
            )
          )
      );
    },
  },
  'page.snapshot': {
    async run(job) {
      const payload = job.payload as {
        pageId: string;
        reason?: Parameters<typeof takePageSnapshot>[0]['reason'];
        actorType?: 'user' | 'agent';
        actorId: string;
      };
      await takePageSnapshot({
        tenantId: job.tenantId,
        pageId: payload.pageId,
        reason: payload.reason ?? 'quiet',
        actorType: payload.actorType ?? 'user',
        actorId: payload.actorId,
        manual: false,
      });
    },
  },
  'document.reindex': {
    async run(job, ctx) {
      const payload = job.payload as { documentId: string; operator?: boolean };
      await reindexDocument(job.tenantId, payload.documentId, ctx.embeddingProvider, {
        storage: ctx.storage,
        operator: payload.operator === true,
      });
    },
  },
  'version.index': {
    async run(job, ctx) {
      const payload = job.payload as { versionId: string };
      const result = await indexVersion(
        { tenantId: job.tenantId, versionId: payload.versionId },
        ctx.embeddingProvider,
        { storage: ctx.storage }
      );
      if (result.outcome === 'skipped') {
        console.warn(
          `[worker] version.index: version ${payload.versionId} not indexed (skipped: ${result.reason})`
        );
      }
    },
    /**
     * Marks the version `failed` with a neutral error text ("Indexing failed
     * after N attempts: <cause>", the cause generic unless it is an AppError's;
     * see `failedVersionError`; NUL-free, at most 500 characters), only while it is
     * still `indexing`: a version withdrawn, superseded or indexed meanwhile
     * keeps its status. A retry (POST /versions/:id/retry) revives it.
     */
    async onDeadLetter(job, error, thrown) {
      const payload = job.payload as { versionId?: unknown };
      if (typeof payload?.versionId !== 'string') return;
      const versionId = payload.versionId;
      await withTenantTx(job.tenantId, (tx) =>
        tx
          .update(versions)
          .set({ status: 'failed', error: failedVersionError(job.attempts, error, thrown) })
          .where(
            and(
              eq(versions.tenantId, job.tenantId),
              eq(versions.id, versionId),
              eq(versions.status, 'indexing')
            )
          )
      );
    },
  },
};
