import { Server, type Extension, type Hocuspocus } from '@hocuspocus/server';
import { guardDrawings } from './drawingGuard.js';
import { guardTitle } from './titleGuard.js';
import { Database } from '@hocuspocus/extension-database';
import { and, eq, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { embeddedFileIds, isFixedFolder, listPageFiles, openYDoc, pageHasText, samePageContent } from '@kinote/core';
import { documents, withTenantTx, pages, pageFieldValues } from '@kinote/db';
import { AppError, EDITOR_FORMAT, EDITOR_FORMAT_PARAM, FIELDS_MAP, mayWriteFormat, storableFields } from '@kinote/contracts';
import { DEFAULT_COLLAB_MAX_MESSAGE_BYTES, parseDocumentName } from '@kinote/shared';
import { authenticateCollabConnection, type CollabContext } from './auth.js';
import { handleInternalRequest } from './internal.js';
import { recordPageTransactions } from './recorder.js';
import {
  markStored,
  newServerState,
  registerCollabServer,
  type CollabServerDeps,
} from './serverState.js';

export { resolveOriginActor, type OriginActor, type DirectOrigin } from './origin.js';
export { openDirectSession, type DirectSession } from './directSession.js';
export { collabServerDeps, collabSettle, trackCollabWork } from './serverState.js';
export { flushDocument, replaceDocumentBlocks, INTERNAL_PATHS } from './internal.js';
export { BLOCK_FRAGMENT } from './fragment.js';
export { changedBlockIds, changesPage } from './attribution.js';

export type { CollabServerDeps } from './serverState.js';

/**
 * The Hocuspocus instance the factory builds. Its websocket/HTTP server is
 * always attached (`server.server.listen(port)`, `server.server.destroy()`).
 */
export type CollabServer = Hocuspocus<CollabContext> & { server: Server<CollabContext> };

const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_MAX_DEBOUNCE_MS = 5000;

function requireDocumentName(name: string): { tenantId: string; pageId: string } {
  const parsed = parseDocumentName(name);
  if (!parsed) throw new Error(`Malformed collab document name: ${name}`);
  return parsed;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rewrites the page's `page_field_values` from its `fields` map: one row per
 * key, raw (never checked against the collection's fields; readers do that).
 * A key that isn't a field id can't be one, and a value Postgres can't
 * store can't be either: both are left out.
 */
async function mirrorFieldValues(
  tx: Parameters<Parameters<typeof withTenantTx>[1]>[0],
  tenantId: string,
  pageId: string,
  state: Uint8Array
): Promise<void> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  // Only what Postgres can store: a NUL in one value must never fail the page's own save.
  const rows = Object.entries(storableFields(doc.getMap(FIELDS_MAP).toJSON()))
    .filter(([key, value]) => UUID_RE.test(key) && value !== null)
    .map(([fieldId, value]) => ({ tenantId, pageId, fieldId, value }));
  await tx.delete(pageFieldValues).where(and(eq(pageFieldValues.tenantId, tenantId), eq(pageFieldValues.pageId, pageId)));
  if (rows.length > 0) await tx.insert(pageFieldValues).values(rows);
}

/** The title of a partner account's folder, which people cannot change; null for every other page. */
function titleToKeep({ tenantId, pageId }: { tenantId: string; pageId: string }): Promise<string | null> {
  return withTenantTx(tenantId, async (tx) => {
    if (!(await isFixedFolder(tx, tenantId, pageId))) return null;
    const [doc] = await tx.select({ title: documents.title }).from(documents).where(and(eq(documents.tenantId, tenantId), eq(documents.id, pageId)));
    return doc?.title ?? null;
  });
}

/** Postgres store: the page's whole Yjs state lives in `pages.ydoc_state`. */
function pageStateStore(): Database {
  return new Database({
    async fetch({ documentName }) {
      const { tenantId, pageId } = requireDocumentName(documentName);
      return withTenantTx(tenantId, async (tx) => {
        const [row] = await tx
          .select({ ydocState: pages.ydocState })
          .from(pages)
          .where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)));
        return row?.ydocState ?? null;
      });
    },
    async store({ documentName, state }) {
      const { tenantId, pageId } = requireDocumentName(documentName);
      const bytes = Buffer.from(state);
      const ydoc = openYDoc(bytes);
      await withTenantTx(tenantId, async (tx) => {
        // The document row before the page row, as a snapshot, a move and a delete take them: `page_files` refers to
        // the document, so the other way round the two could wait for each other and one would be stopped.
        await tx
          .select({ one: sql`1` })
          .from(documents)
          .where(and(eq(documents.tenantId, tenantId), eq(documents.id, pageId)))
          .for('key share');
        // A store that changes what the page says also marks the page
        // live-changed (R20), so a snapshot that read the older state just
        // before this landed cannot leave the page looking unchanged since
        // it. Identical bytes change nothing and are not written again.
        const [before] = await tx
          .select({ ydocState: pages.ydocState })
          .from(pages)
          .where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)))
          .for('no key update');
        if (!before || bytes.equals(before.ydocState)) return;
        const same = samePageContent(openYDoc(before.ydocState), ydoc);
        const changed = await tx
          .update(pages)
          .set({
            ydocState: bytes,
            hasText: pageHasText(ydoc),
            filesListedAt: sql`now()`,
            ...(same ? {} : { liveUpdatedAt: sql`now()`, liveChangedSinceSnapshot: true }),
          })
          .where(
            and(
              eq(pages.tenantId, tenantId),
              eq(pages.documentId, pageId)
            )
          )
          .returning({ id: pages.documentId });
        // Collection views read field values from this mirror, and "where is this file used" the list of files,
        // both kept in the same transaction as the state they come from.
        if (changed.length > 0) {
          await mirrorFieldValues(tx, tenantId, pageId, state);
          await listPageFiles(tx, tenantId, pageId, embeddedFileIds(ydoc));
        }
      });
    },
  });
}

/**
 * Builds a collab server: Hocuspocus 4 with signed-token authentication, the
 * Postgres page store, and per-transaction authorship bookkeeping. Nothing
 * is shared between instances, so tests (and future shards) can run several
 * side by side.
 *
 * `extraHooks` is merged in as one more extension after the built-in ones —
 * a seam for tests to observe hooks (e.g. `onChange`, `onStoreDocument`).
 *
 * The HTTP server defaults to port 0 (any free port) until `listen(port)`.
 */
export function createCollabServer(
  deps: CollabServerDeps,
  extraHooks?: Partial<Extension<CollabContext>>
): CollabServer {
  const state = newServerState(deps);

  const core: Extension<CollabContext> = {
    extensionName: 'KinoteCollab',
    // First among the extensions: its afterLoadDocument attaches the
    // transaction recorder before anything else can touch the loaded document.
    priority: 1000,
    async onConnect({ documentName, socketId }) {
      if (deps.logConnections) console.debug(`[collab] ws connect ${documentName} (${socketId})`);
    },
    async onDisconnect({ documentName, socketId }) {
      if (deps.logConnections) console.debug(`[collab] ws disconnect ${documentName} (${socketId})`);
    },
    async onAuthenticate({ token, documentName, connectionConfig, requestParameters }) {
      // Throws (refusing the connection) for a bad, expired, or mismatched token.
      const context = await authenticateCollabConnection(
        token,
        documentName,
        deps.collabTokenSecret
      );
      // Refused rather than made read-only: the tab believes it may write, and would lose what it types without
      // knowing. It asks for a new token, and the API's answer says what is the matter.
      if (!context.readOnly && !mayWriteFormat(requestParameters.get(EDITOR_FORMAT_PARAM), deps.editorFormat ?? EDITOR_FORMAT)) {
        throw new AppError('forbidden', 'This tab is older than the page format.');
      }
      // A read-only connection may sync, but its updates are dropped and
      // answered with a negative sync status.
      connectionConfig.readOnly = context.readOnly;
      return context;
    },
    async afterLoadDocument({ document, documentName }) {
      // Attached after the stored state was applied: the initial load is
      // never attributed. Every later transaction with an actor is recorded.
      recordPageTransactions(state, document, documentName);
      // Drawing elements keep Excalidraw's merge rule whatever order Yjs settled them in.
      guardDrawings(document);
      const fixedTitle = await titleToKeep(requireDocumentName(documentName));
      if (fixedTitle !== null) guardTitle(document, fixedTitle);
    },
    async beforeUnloadDocument({ document, documentName, instance }) {
      // Hocuspocus unloads by name, and a copy the server edited itself twice. When someone opened the page in between,
      // the second time would drop the copy they are on: they would go on typing where nobody else sees it. Throwing
      // keeps a copy; without a message nothing is logged.
      if (instance.documents.get(documentName) !== document) throw new Error();
    },
    async afterStoreDocument(payload) {
      // Runs only when every onStoreDocument hook succeeded: the evidence
      // `storeDocumentNow` checks, since Hocuspocus swallows store errors.
      markStored(state, payload);
    },
    async onRequest({ request, response, instance }) {
      // The internal endpoints; every other path falls through untouched.
      await handleInternalRequest(instance, request, response);
    },
  };

  const server = new Server<CollabContext>({
    port: 0,
    ...(deps.address ? { address: deps.address } : {}),
    quiet: true,
    // main.ts owns signal handling (it also closes the database pool).
    stopOnSignals: false,
    debounce: deps.debounceMs ?? DEFAULT_DEBOUNCE_MS,
    maxDebounce: deps.maxDebounceMs ?? DEFAULT_MAX_DEBOUNCE_MS,
    // Checked by ws per frame, before authentication and before the frame is buffered.
    websocketOptions: { maxPayload: deps.maxMessageBytes ?? DEFAULT_COLLAB_MAX_MESSAGE_BYTES },
    extensions: [core, pageStateStore(), ...(extraHooks ? [extraHooks as Extension] : [])],
  });

  const hocuspocus = server.hocuspocus as CollabServer;
  registerCollabServer(hocuspocus, state);
  return hocuspocus;
}
