import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import * as Y from 'yjs';
import { createServerEditor } from '@kinote/shared';
import type { Hocuspocus } from '@hocuspocus/server';
import { and, eq } from 'drizzle-orm';
import { withTenantTx, documents, pages, spaces } from '@kinote/db';
import {
  AppError,
  CollabApplyBlockOpsRequestSchema,
  CollabFlushRequestSchema,
  CollabReplaceBlocksRequestSchema,
  CollabReplacePageRequestSchema,
  CollabRevokeRequestSchema,
  CollabSetTitleRequestSchema,
  CollabSetFieldsRequestSchema,
  FIELDS_MAP,
  DRAWINGS_MAP,
  isDrawingElement,
  type DrawingElement,
  canonicalFieldJson,
  ERROR_SENTENCES,
  type ErrorCode,
} from '@kinote/contracts';
import { docFingerprint } from '@kinote/core';
import { parseDocumentName } from '@kinote/shared';
import type { CollabContext } from './auth.js';
import { openTrustedDirectSession } from './directSession.js';
import { applyBlockOps, replacePageParts } from './blockOps.js';
import { BLOCK_FRAGMENT } from './fragment.js';
import { collabServerDeps, storeDocumentNow } from './serverState.js';

/**
 * The privileged API-to-collab endpoints. Every request must carry the shared
 * `x-internal-secret`; nothing here checks a collab token, so these paths must
 * never be reachable without it.
 */
export const INTERNAL_PATHS = {
  flush: '/internal/flush',
  replaceBlocks: '/internal/replace-blocks',
  replacePage: '/internal/replace-page',
  applyBlockOps: '/internal/apply-block-ops',
  setTitle: '/internal/set-title',
  setFields: '/internal/set-fields',
  revoke: '/internal/revoke',
} as const;

/**
 * Close code of a revoked websocket: Hocuspocus' "Reset Connection". The
 * provider treats it like any dropped socket: it reconnects and sends a
 * token again (the console fetches a fresh one).
 */
export const REVOKED_CLOSE = { code: 4205, reason: 'Reset Connection' } as const;

/** Largest JSON body the internal endpoints read. */
export const MAX_INTERNAL_BODY_BYTES = 8 * 1024 * 1024;

const blockNote = createServerEditor();

function requireDocument(name: string): { tenantId: string; pageId: string } {
  const parsed = parseDocumentName(name);
  if (!parsed) throw new AppError('validation_failed', 'Malformed collab document name.');
  return parsed;
}

/**
 * POST /internal/flush: stores the document now when it is loaded (what
 * clients typed is in `pages.ydoc_state` when this resolves). A document that
 * is not loaded has nothing unsaved, so that is a no-op.
 */
export async function flushDocument(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabFlushRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const { documentName } = parsed.data;
  requireDocument(documentName);

  const document = server.documents.get(documentName);
  if (!document || document.isLoading) return;
  await storeDocumentNow(server, document, {});
}

/**
 * The context a trusted (secret-authenticated) direct session edits under:
 * the page must exist for that tenant; the actor is the one the caller names.
 */
async function trustedContext(
  tenantId: string,
  pageId: string,
  actor: { type: 'user' | 'agent'; id: string }
): Promise<CollabContext> {
  const [row] = await withTenantTx(tenantId, (tx) =>
    tx
      .select({ spaceId: documents.spaceId, kind: documents.kind, quietSeconds: spaces.quietSeconds })
      .from(documents)
      .innerJoin(
        pages,
        and(eq(pages.tenantId, documents.tenantId), eq(pages.documentId, documents.id))
      )
      .innerJoin(spaces, and(eq(spaces.tenantId, documents.tenantId), eq(spaces.id, documents.spaceId)))
      .where(
        and(
          eq(documents.tenantId, tenantId),
          eq(documents.id, pageId),
          eq(pages.tenantId, tenantId),
          eq(spaces.tenantId, tenantId)
        )
      )
  );
  if (!row || row.kind !== 'page') throw new AppError('page_not_found');
  return {
    tenantId,
    pageId,
    spaceId: row.spaceId,
    actorType: actor.type,
    actorId: actor.id,
    quietSeconds: row.quietSeconds,
    readOnly: false,
  };
}

/**
 * POST /internal/replace-blocks: replaces the live page content with `blocks`
 * and its title, as one transaction attributed to `actor` with `source`
 * (`restore` never marks the page agent-changed, `agent` does). Connected
 * clients see the change live; it is stored before this resolves.
 */
export async function replaceDocumentBlocks(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabReplaceBlocksRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const { documentName, title, blocks, actor, source, fields, drawings } = parsed.data;
  const { tenantId, pageId } = requireDocument(documentName);

  // Convert once off-document first: invalid blocks are refused before the
  // live fragment is touched (a throw mid-transaction would leave it cleared).
  try {
    blockNote.blocksToYXmlFragment(blocks as any, new Y.Doc().getXmlFragment(BLOCK_FRAGMENT));
  } catch {
    throw new AppError('validation_failed', 'The blocks are not valid page content.');
  }

  const context = await trustedContext(tenantId, pageId, actor);
  const session = await openTrustedDirectSession(server, documentName, context);
  try {
    await session.transact({ source, actorId: actor.id }, (doc) => {
      const fragment = doc.getXmlFragment(BLOCK_FRAGMENT);
      fragment.delete(0, fragment.length);
      blockNote.blocksToYXmlFragment(blocks as any, fragment);
      doc.getMap('meta').set('title', title);
      if (fields) {
        const map = doc.getMap(FIELDS_MAP);
        for (const key of [...map.keys()]) if (!(key in fields)) map.delete(key);
        for (const [key, value] of Object.entries(fields)) map.set(key, value);
      }
      if (drawings) restoreDrawings(doc, drawings);
    });
  } finally {
    await session.close();
  }
}

/**
 * Each named drawing's scene becomes `elements`: every element is written
 * with a version past the live one (so open editors take it over what they
 * hold), and live elements not in `elements` become tombstones the same way.
 * Drawings not named are left alone.
 */
function restoreDrawings(doc: Y.Doc, drawings: Record<string, DrawingElement[]>) {
  const root = doc.getMap<Y.Map<unknown>>(DRAWINGS_MAP);
  const nonce = () => randomInt(0, 2 ** 31);
  for (const [drawingId, elements] of Object.entries(drawings)) {
    let scene = root.get(drawingId);
    if (!(scene instanceof Y.Map)) {
      scene = new Y.Map();
      root.set(drawingId, scene);
    }
    const kept = new Set<string>();
    for (const element of elements) {
      const live = scene.get(element.id);
      const liveVersion = isDrawingElement(live) ? live.version : 0;
      scene.set(element.id, { ...element, isDeleted: false, version: Math.max(liveVersion, element.version) + 1, versionNonce: nonce() });
      kept.add(element.id);
    }
    for (const [id, live] of [...scene.entries()]) {
      if (kept.has(id) || !isDrawingElement(live) || live.isDeleted) continue;
      scene.set(id, { ...live, isDeleted: true, version: live.version + 1, versionNonce: nonce() });
    }
  }
}

/**
 * POST /internal/set-fields: sets (or, for null, removes) field values of a
 * live page in one transaction attributed to `actor` with `source`. Nothing
 * else on the page changes.
 */
export async function setDocumentFields(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabSetFieldsRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const { documentName, actor, source, values } = parsed.data;
  const { tenantId, pageId } = requireDocument(documentName);

  const context = await trustedContext(tenantId, pageId, actor);
  const session = await openTrustedDirectSession(server, documentName, context);
  try {
    await session.transact({ source, actorId: actor.id }, (doc) => {
      const map = doc.getMap(FIELDS_MAP);
      for (const [key, value] of Object.entries(values)) {
        if (value === null || value === undefined) map.delete(key);
        else map.set(key, value);
      }
    });
  } finally {
    await session.close();
  }
}

/**
 * POST /internal/apply-block-ops: inserts, replaces or removes single
 * top-level blocks of the live page, and sets field values, all in one
 * transaction attributed to `actor` with `source`. Every new block is converted off-document first and
 * every addressed block checked before the live fragment is touched: one
 * missing block is 404 `block_not_found` and nothing changes.
 */
export async function applyDocumentBlockOps(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabApplyBlockOpsRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const { documentName, actor, source, ops } = parsed.data;
  const { tenantId, pageId } = requireDocument(documentName);

  const blockOps = ops.filter((op) => op.op !== 'set_field');
  const fieldOps = ops.filter((op) => op.op === 'set_field');
  for (const op of blockOps) {
    if (op.op === 'remove') continue;
    try {
      blockNote.blocksToYXmlFragment(op.blocks as any, new Y.Doc().getXmlFragment(BLOCK_FRAGMENT));
    } catch {
      throw new AppError('validation_failed', 'The blocks are not valid page content.');
    }
  }

  const context = await trustedContext(tenantId, pageId, actor);
  const session = await openTrustedDirectSession(server, documentName, context);
  try {
    await session.transact({ source, actorId: actor.id }, (doc) => {
      // Every check comes before any change: the field expectations here,
      // then applyBlockOps checks its blocks before it mutates.
      const fields = doc.getMap(FIELDS_MAP);
      for (const op of fieldOps) {
        if (op.expected !== undefined && canonicalFieldJson(fields.get(op.fieldId)) !== op.expected) {
          throw new AppError('block_changed');
        }
      }
      if (blockOps.length > 0) applyBlockOps(doc.getXmlFragment(BLOCK_FRAGMENT), blockOps);
      for (const op of fieldOps) {
        if (op.value === null || op.value === undefined) fields.delete(op.fieldId);
        else fields.set(op.fieldId, op.value);
      }
    });
  } finally {
    await session.close();
  }
}

/**
 * POST /internal/replace-page: an agent's new title and text for a live page in one transaction. The page must still
 * be exactly what the plan was made from (`expected`), else 409 `block_changed` and nothing changes. Connected
 * clients see the change live; it is stored before this resolves.
 */
export async function replaceDocumentPage(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabReplacePageRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const { documentName, title, actor, expected, parts } = parsed.data;
  const { tenantId, pageId } = requireDocument(documentName);
  const fresh = parts.flatMap((p) => ('block' in p ? [p.block] : []));
  try {
    blockNote.blocksToYXmlFragment(fresh as any, new Y.Doc().getXmlFragment(BLOCK_FRAGMENT));
  } catch {
    throw new AppError('validation_failed', 'The blocks are not valid page content.');
  }

  const context = await trustedContext(tenantId, pageId, actor);
  const session = await openTrustedDirectSession(server, documentName, context);
  try {
    await session.transact({ source: 'agent', actorId: actor.id }, (doc) => {
      if (docFingerprint(doc) !== expected) throw new AppError('block_changed');
      replacePageParts(doc.getXmlFragment(BLOCK_FRAGMENT), parts);
      const meta = doc.getMap('meta');
      if (meta.get('title') !== title) meta.set('title', title);
    });
  } finally {
    await session.close();
  }
}

/**
 * POST /internal/set-title: renames a live page. Only the title changes; the
 * blocks are untouched. The change is attributed to `actor` as a human edit
 * (`restore` and `agent` are not offered here): the title is part of the
 * indexed text, so a rename is a content change like any other.
 */
export async function setDocumentTitle(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabSetTitleRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const { documentName, title, actor } = parsed.data;
  const { tenantId, pageId } = requireDocument(documentName);

  const context = await trustedContext(tenantId, pageId, actor);
  const session = await openTrustedDirectSession(server, documentName, context);
  try {
    await session.transact({ source: actor.type === 'agent' ? 'agent' : 'human', actorId: actor.id }, (doc) => {
      doc.getMap('meta').set('title', title);
    });
  } finally {
    await session.close();
  }
}

/**
 * POST /internal/revoke: closes the websocket under every live connection of
 * `tenant_id` (only `user_id`'s when given). The API calls it after an admin
 * change that can alter access (member removed or re-roled, grants, groups).
 * The clients reconnect and authenticate again, and `authenticateCollabConnection`
 * re-reads the role: a removed member is refused, a demoted one read-only.
 *
 * The whole socket is closed, not only the document connection: a closed
 * document connection alone leaves the provider's socket open and
 * unauthenticated, with nothing that makes it authenticate again. Other
 * documents multiplexed on the same socket reconnect with it.
 */
export async function revokeConnections(server: Hocuspocus, input: unknown): Promise<void> {
  const parsed = CollabRevokeRequestSchema.safeParse(input);
  if (!parsed.success) throw new AppError('validation_failed');
  const tenantId = parsed.data.tenant_id.toLowerCase();
  const userId = parsed.data.user_id?.toLowerCase();

  const sockets = new Set<{ close(code?: number, reason?: string): void }>();
  for (const document of server.documents.values()) {
    for (const connection of document.getConnections()) {
      const context = connection.context as CollabContext | undefined;
      if (!context || context.tenantId.toLowerCase() !== tenantId) continue;
      if (
        userId !== undefined &&
        !(context.actorType === 'user' && context.actorId.toLowerCase() === userId)
      ) {
        continue;
      }
      sockets.add(connection.webSocket);
    }
  }
  for (const socket of sockets) {
    try {
      socket.close(REVOKED_CLOSE.code, REVOKED_CLOSE.reason);
    } catch {
      // Already closing or gone: nothing left to revoke.
    }
  }
}

const HANDLERS: Record<string, (server: Hocuspocus, input: unknown) => Promise<void>> = {
  [INTERNAL_PATHS.flush]: flushDocument,
  [INTERNAL_PATHS.replaceBlocks]: replaceDocumentBlocks,
  [INTERNAL_PATHS.replacePage]: replaceDocumentPage,
  [INTERNAL_PATHS.applyBlockOps]: applyDocumentBlockOps,
  [INTERNAL_PATHS.setTitle]: setDocumentTitle,
  [INTERNAL_PATHS.setFields]: setDocumentFields,
  [INTERNAL_PATHS.revoke]: revokeConnections,
};

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time secret check; hashing first makes the lengths always equal. */
function secretMatches(presented: string | string[] | undefined, expected: string): boolean {
  if (typeof presented !== 'string' || presented === '' || expected === '') return false;
  return timingSafeEqual(digest(presented), digest(expected));
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

function sendError(response: ServerResponse, code: ErrorCode, status: number, headers = {}): void {
  sendJson(response, status, { error: code, message: ERROR_SENTENCES[code] }, headers);
}

class BodyTooLarge extends Error {}

/**
 * Replies and closes the connection without reading the rest of the body
 * (401, 413), so a caller cannot tie the connection up by streaming more.
 * `Connection: close` makes Node end and destroy the socket once the reply is
 * flushed. A client still pushing a large body at that moment may see a reset
 * instead of the reply; either way the call has failed and nothing is held.
 */
function sendAndClose(
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  body: unknown
): void {
  response.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
  response.end(JSON.stringify(body), () => request.destroy());
}

/**
 * Reads the whole JSON body, up to `limit` bytes. A declared or streamed size
 * over the limit rejects with BodyTooLarge as soon as it is known, without
 * reading further.
 */
function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      reject(new BodyTooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    request.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        chunks.length = 0;
        request.pause();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    request.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

async function handleInternal(
  server: Hocuspocus,
  handler: (server: Hocuspocus, input: unknown) => Promise<void>,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const { internalSecret } = collabServerDeps(server);
  if (!secretMatches(request.headers['x-internal-secret'], internalSecret)) {
    return sendAndClose(request, response, 401, {
      error: 'unauthenticated',
      message: ERROR_SENTENCES.unauthenticated,
    });
  }
  if (request.method !== 'POST') {
    request.resume();
    return sendJson(
      response,
      405,
      { error: 'validation_failed', message: 'Only POST is allowed here.' },
      { Allow: 'POST' }
    );
  }

  let input: unknown;
  try {
    const raw = await readBody(request, MAX_INTERNAL_BODY_BYTES);
    input = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    if (err instanceof BodyTooLarge) {
      return sendAndClose(request, response, 413, {
        error: 'validation_failed',
        message: 'The request body is too large.',
      });
    }
    return sendError(response, 'validation_failed', 400);
  }

  try {
    await handler(server, input);
    response.writeHead(204);
    response.end();
  } catch (err) {
    if (err instanceof AppError) {
      return sendJson(response, err.statusCode, { error: err.code, message: err.message });
    }
    console.error(
      `[collab] internal ${request.url} failed:`,
      err instanceof Error ? err.message : err
    );
    return sendError(response, 'internal_error', 500);
  }
}

/**
 * The internal handler for a request target, or undefined. Matches the raw
 * origin-form path exactly (query string ignored) without URL parsing: Node
 * accepts request targets that `new URL` rejects (`http://[x`, `//[`), and
 * this must never throw. Anything else (absolute-form, unknown) is not internal.
 */
function internalHandlerFor(url: unknown) {
  if (typeof url !== 'string') return undefined;
  const path = url.split('?', 1)[0];
  return Object.hasOwn(HANDLERS, path) ? HANDLERS[path] : undefined;
}

/**
 * The Hocuspocus 4 `onRequest` hook for the internal endpoints. Any other
 * request target resolves untouched, so later hooks and Hocuspocus' default
 * response (`GET /`, a health check) still run. For an internal path the reply
 * is sent here and the hook rejects with `null`: Hocuspocus then skips the
 * remaining hooks and its default response without logging an error.
 *
 * It never rejects with anything else: Hocuspocus re-throws a truthy hook
 * error out of its async request listener, an unhandled rejection that would
 * take the whole collab process (and every unsaved edit) down.
 */
export async function handleInternalRequest(
  server: Hocuspocus,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  let handler: ReturnType<typeof internalHandlerFor>;
  try {
    handler = internalHandlerFor(request.url);
  } catch {
    return;
  }
  if (!handler) return;
  try {
    await handleInternal(server, handler, request, response);
  } catch (err) {
    try {
      console.error('[collab] internal request failed:', err instanceof Error ? err.message : err);
      if (!response.headersSent) sendError(response, 'internal_error', 500);
      else response.end();
    } catch {
      // The connection is already gone; nothing more to report.
    }
  }
  throw null;
}
