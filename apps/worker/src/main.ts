import { assertEmbeddingDimensions, closeDb, initDb, readModelSettings } from '@kinote/db';
import { createExtractor, EMBEDDING_DIMENSIONS, modelFactoriesFrom, ModelProviders, ModelSettingsCache } from '@kinote/core';
import { HttpCollabClient, createObjectStorage, createSmtpMailer, loadConfig, routerProviderProblem } from '@kinote/shared';
import { renderDrawingSvg } from './export/drawingSvg.js';
import { runWorkerLoop } from './runner.js';
import { LIMIT_SWEEP_INTERVAL_MS, runLimitNotices } from './limitNotices.js';
import { PARTNER_PURGE_INTERVAL_MS, runPartnerPurge } from './partnerPurge.js';
import { CHANGES_PRUNE_INTERVAL_MS, pruneDocumentChanges } from './changesPrune.js';
import { PAGE_FILES_INTERVAL_MS, runPageFilesSweep } from './pageFilesSweep.js';
import { THUMBNAIL_INTERVAL_MS, runThumbnailSweep } from './thumbnailSweep.js';
import { scheduleSweep } from './schedule.js';

const POLL_INTERVAL_MS = 1000;

async function main(): Promise<void> {
  const config = loadConfig();
  const routerProblem = routerProviderProblem(config);
  if (routerProblem) throw new Error(routerProblem);
  const db = initDb({ url: config.DATABASE_URL });
  await assertEmbeddingDimensions(db, EMBEDDING_DIMENSIONS);
  // Models and rates: the control plane's stored settings, each falling back to the env.
  const modelCache = new ModelSettingsCache(() => readModelSettings(db), config);
  await modelCache.refresh();
  const stopModelRefresh = modelCache.start();
  const models = new ModelProviders(modelCache, modelFactoriesFrom(config));
  const provider = models.embedding();
  if (provider.dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Embedding provider "${provider.model}" produces ${provider.dimensions}-dimension vectors ` +
        `but the index is halfvec(${EMBEDDING_DIMENSIONS}).`
    );
  }
  const storage = createObjectStorage(config);
  await storage.ensureBucket();
  const extractor = createExtractor(config);

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  // Limit emails and the export-ready email: the same SMTP settings as the api. Without SMTP_URL, none
  // (exports still finish, unannounced).
  const mailer = config.SMTP_URL
    ? createSmtpMailer({
        smtpUrl: config.SMTP_URL,
        from: config.MAIL_FROM!,
        publicUrl: config.PUBLIC_URL!,
        ...(config.MAIL_REPLY_TO ? { replyTo: config.MAIL_REPLY_TO } : {}),
        brand: { companyLine: config.MAIL_COMPANY_LINE ?? null, supportAddress: config.MAIL_SUPPORT_ADDRESS ?? null },
      })
    : null;
  const sweepLog = { error: (obj: object, msg: string) => console.error(`[worker] ${msg}`, obj) };
  const limitSweep = mailer
    ? scheduleSweep({
        intervalMs: LIMIT_SWEEP_INTERVAL_MS,
        signal: controller.signal,
        run: () => runLimitNotices({ mailer, now: new Date(), log: sweepLog }),
        log: sweepLog,
        failed: 'limit email sweep failed',
      })
    : Promise.resolve();
  // Closed partner accounts past their 30 days (needs no mail server).
  const purgeSweep = scheduleSweep({
    intervalMs: PARTNER_PURGE_INTERVAL_MS,
    signal: controller.signal,
    run: () => runPartnerPurge({ storage, log: sweepLog }),
    log: sweepLog,
    failed: 'partner erase sweep failed',
  });
  const changesSweep = scheduleSweep({
    intervalMs: CHANGES_PRUNE_INTERVAL_MS,
    signal: controller.signal,
    run: pruneDocumentChanges,
    log: sweepLog,
    failed: 'clearing old changes failed',
  });

  // Which files pages show, for pages saved by a server that did not keep it.
  const pageFilesSweep = scheduleSweep({
    intervalMs: PAGE_FILES_INTERVAL_MS,
    signal: controller.signal,
    run: () => runPageFilesSweep({ log: sweepLog }),
    log: sweepLog,
    failed: "listing pages' files failed",
  });
  // Small pictures of files from before Kinote made them.
  const thumbnailSweep = scheduleSweep({
    intervalMs: THUMBNAIL_INTERVAL_MS,
    signal: controller.signal,
    run: () => runThumbnailSweep({ storage, extractor, log: sweepLog }),
    log: sweepLog,
    failed: 'making small pictures failed',
  });

  console.log(`[worker] started (router: ${config.ROUTER_PROVIDER} ${modelCache.current().routerModel ?? ''})`.trimEnd());
  try {
    await runWorkerLoop({
      intervalMs: POLL_INTERVAL_MS,
      signal: controller.signal,
      embeddingProvider: provider,
      storage,
      extractor,
      maxExtractedChars: config.MAX_EXTRACTED_CHARS,
      placementModel: models.routing(),
      collab: new HttpCollabClient(config.COLLAB_INTERNAL_URL, config.INTERNAL_SECRET),
      renderDrawingSvg,
      ...(mailer ? { mailer } : {}),
      aiDailyLimit: config.TENANT_DAILY_AI_ACTIONS,
      creditRates: () => modelCache.current().creditRates,
      models,
    });
  } finally {
    controller.abort();
    await Promise.all([limitSweep, purgeSweep, changesSweep, pageFilesSweep, thumbnailSweep]);
    stopModelRefresh();
    await closeDb();
  }
  console.log('[worker] stopped');
}

main().catch((err: unknown) => {
  console.error('worker failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
