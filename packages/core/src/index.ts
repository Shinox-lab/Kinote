export {
  requireSpaceRole,
  requireDocumentRole,
  getReadableSpaceIds,
  assertValidUuid,
  isTenantAdmin,
  ownerActorOf,
  type Actor,
  type SpaceRole,
  type SpaceAccess,
  type SpaceRoleOptions,
  type DocumentRoleOptions,
} from './permissions.js';
export { assertNotFixedFolder, fixedFolderIds, isFixedFolder } from './fixedFolders.js';
export { takePageSnapshot, type TakePageSnapshotHooks } from './snapshot.js';
export { listPageFiles, settlePageFiles } from './pageFiles.js';
export { embeddedFileIds, openYDoc, pageHasText, samePageContent, settleHasText } from './pageContent.js';
export { putInTrash, takeFromTrash, leaveRestInTrash, OUT_OF_TRASH, UNDO_WINDOW_MS } from './trash.js';
export { withdrawLiveVersions } from './withdraw.js';
export { indexVersion, type IndexVersionResult, type IndexDeps } from './indexing/indexVersion.js';
export { enqueueReindex, indexedChildPages, reindexDocument } from './indexing/reindex.js';
export { loadFileChunks } from './files/loadChunks.js';
export { principalKey, chunkInboxOwner, pageSlugScope } from './indexing/inboxOwner.js';
export {
  chunkPageBlocks,
  DEFAULT_CHUNK_OPTIONS,
  type ChunkOptions,
  type RawChunk,
} from './indexing/chunkPage.js';
export {
  EMBEDDING_DIMENSIONS,
  DeterministicEmbeddingProvider,
  OpenAIEmbeddingProvider,
  createEmbeddingProvider,
  defaultEmbeddingProvider,
  type EmbeddingKind,
  type EmbeddingProvider,
} from './embedding.js';
export {
  DeterministicAnswerProvider,
  NO_RELEVANT_ANSWER,
  OpenAIAnswerProvider,
  createAnswerProvider,
  defaultAnswerProvider,
  type AnswerProvider,
  tableBlock,
} from './answer.js';
export {
  detectFileType,
  detectAnyFile,
  detectFileTypeOf,
  listZipEntries,
  listZipEntriesFrom,
  listZipEntriesAsync,
  cleanFileName,
  DETECT_HEAD_BYTES,
  type DetectInput,
  type DetectedFile,
  type DetectResult,
  type FileHandling,
} from './files/detect.js';
export { readTextNative, parseCsv, htmlToText } from './files/textNative.js';
export { chunkExtracted } from './files/chunkExtracted.js';
export {
  FakeExtractor,
  HttpExtractor,
  UnavailableExtractor,
  createExtractor,
  THUMBNAIL_SIZES,
  type Extractor,
  type ExtractInput,
  type ThumbnailInput,
  type ThumbnailSize,
} from './files/extractor.js';
export { makeThumbnails, thumbnailName } from './files/thumbnails.js';
export {
  fileObjectPath,
  insertFileVersion,
  type InsertFileVersionParams,
  type VersionRow,
} from './files/versions.js';
export { publishStoredVersion, currentFileVersion } from './files/publish.js';
export { fileReviewDecision } from './files/review.js';
export { detectStored,
  extractVersion,
  type ExtractDeps,
  type ExtractVersionResult,
} from './files/extractVersion.js';
export { chatJson, type ChatJsonOptions, type ChatUsage } from './llm/chatJson.js';
export {
  DeterministicPlacementModel,
  OpenAIPlacementModel,
  createPlacementModel,
  defaultPlacementModel,
  type PlacementModel,
  type RoutingModel,
  type CaptureFact,
  type PlanCandidate,
  type PlanField,
  type PlannedOp,
  type PlannedEdit,
  type PlanEditsInput,
  type CaptureShape,
  type CaptureSplit,
  type FileDecision,
  type SplitCaptureInput,
  type DocumentPlacement,
  type PlaceDocumentInput,
  type EntityKind,
  type EdgeType,
  type ExtractedEntity,
  type ExtractedEdge,
} from './placement/model.js';
export { buildPageCard, pageOutline, type BuildPageCardResult } from './placement/pageCard.js';
export {
  extractVersionEntities,
  previousEntityIds,
  deleteOrphanEntities,
  ENTITY_MATCH,
  type ExtractEntitiesResult,
} from './placement/entities.js';
export { deletePlacementIndex, movePlacementIndex, enqueuePlacementJobs } from './placement/derived.js';
export {
  searchPageCards,
  findEntities,
  pagesForEntities,
  entityRelations,
  entityDisplayNames,
  type EntityRelation,
  type PlacementFilter,
  type CardHit,
  type EntityHit,
  type GraphPageHit,
} from './placement/queries.js';
export {
  BRANCH_LIMIT,
  chunkFilterFor,
  vectorBranchSql,
  ftsBranchSql,
  searchSql,
  searchWiki,
  keywordSearchSql,
  keywordSearchWiki,
  type ChunkFilter,
  type SearchOptions,
} from './search/hybridSearch.js';
export { capturesAlwaysReviewed, senderActor, senderAccess, type SenderAccess } from './routing/access.js';
export { docFingerprint } from './edit/docFingerprint.js';
export { formattingLost, pageBlocksMarkdown, planPageReplace, type PagePart } from './edit/replacePage.js';
export { blockUnits, readLiveBlocks, blockText, blockMarkdown, markdownBlocks, encodeBlocksYDoc } from './routing/liveBlocks.js';
export {
  planCapture,
  splitCaptureText,
  decideShape,
  pageTree,
  ROUTING,
  type CheckedEdit,
  type FactPlan,
  type Gate,
  type PlanDeps,
  type PlanFactInput,
  type PlannedFact,
  type PlanAlternative,
} from './routing/plan.js';
export { ensureRouterAgent } from './routing/routerAgent.js';
export {
  routeCapture,
  finishCapture,
  applyPlannedFacts,
  failCapture,
  ROUTING_LEASE_SECONDS,
  QUESTION_TTL_DAYS,
  pageSlug,
  type RouteDeps,
  slugWords,
} from './routing/apply.js';
export { placeFact, recordRoutingExample } from './routing/place.js';
export { previewOf, buildCapturePreview, type CapturePreview } from './routing/preview.js';
export { planDocument, uniqueChildTitle, similarDocumentExamples, type DocumentPlan } from './routing/document.js';
export { routeFileOnlyCapture, FILE_ONLY_NOT_EDITABLE } from './routing/fileOnly.js';
export {
  notify,
  excerptOf,
  memberActors,
  memberNames,
  groupNames,
  groupUsers,
  canOpen,
  usersWithSpaceRole,
  recordPageMentions,
  textMentions,
  hasUnreadAbout,
  type NotificationInput,
  type NotificationKind,
} from './talk/notify.js';
export { resolveFieldValue, type ResolvedFieldValue } from './collections/resolve.js';
export { describeFieldChange, fieldIdOf } from './collections/describe.js';
export { versionDrawings, withDrawingText, withoutDrawingText } from './drawings.js';
export { ASK_TABLES, collectionTables, type CollectionTable, type CollectionTableRow } from './search/collectionTable.js';
export { collectionFieldDefs, fieldDefOf, fieldNames, isCollection, pageFieldEntries, rowCollectionOf } from './collections/fields.js';
export { relocateDocument, returnToReview, type RelocateTarget } from './files/relocate.js';
export {
  prepareCaptureFile,
  routedText,
  attachCaptureFile,
  returnCaptureFile,
  CAPTURE_FILE_MAX_CHARS,
  CAPTURE_FILE_MESSAGES,
  type CaptureFileState,
} from './routing/captureFile.js';
export { seedDemo, uploadDemoFiles, signUpAccount, uniqueSuffix, DEMO_PASSWORD, type Demo, type DemoAccount, type DemoFile, type DemoHttp, type SeedInto, type SeedOptions } from './demo/seed.js';
export { readDemoFiles } from './demo/files.js';
export { people as demoPeople, workspace as demoWorkspace, type PersonKey as DemoPersonKey } from './demo/content.js';
export { estimateTokens, reportModelCall, withUsageScope, type ModelCall, type UsageScope } from './usage/meter.js';
export { creditVerdict, indexHeld, type CreditState, type CreditVerdict } from './usage/standing.js';
export { assertSeatFor, assertStorageFor, countSeats } from './usage/capacity.js';
export {
  effectiveModelSettings,
  ModelSettingsCache,
  MODEL_SETTINGS_TTL_MS,
  type EffectiveModelSettings,
  type ModelEnv,
  type ProviderKind,
} from './models/settings.js';
export { delegating, modelFactoriesFrom, ModelProviders, type ModelFactories } from './models/providers.js';
export { EDITABLE_BLOCK_TYPES, replaceInBlock } from './edit/replaceInBlock.js';
export { buildExport, type BuildExportOptions } from './export/buildExport.js';
export { collectWorkspace, inboxItemIncluded, splitExt, INBOX_FOLDER, type ExportDoc, type ExportPlan } from './export/collect.js';
export { contentsZip, type ContentsZipPlan } from './export/contentsZip.js';
export { PathAllocator, safeName } from './export/paths.js';
