// Saving a page against a snapshot of it, on a real Postgres (pnpm test:pg; skipped without TEST_DATABASE_URL). A
// snapshot, a move and a delete lock the document row and then the page row. Saving also writes which files the page
// shows, and that refers to the document: were the page row locked first, the two would wait for each other, Postgres
// would stop one of them, and what someone typed might never be stored.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import * as Y from 'yjs';
import { and, eq, sql } from 'drizzle-orm';
import { closeDb, documents, getDb, initDb, lockDocument, pageFiles, pages, spaces, tenants, users, withTenantTx } from '@kinote/db';
import { settlePageFiles } from '@kinote/core';
import { getCollabTokenSecret } from '@kinote/shared';
import { openTrustedDirectSession } from '../src/directSession.js';
import { createCollabServer, type CollabServer } from '../src/server.js';
import { writeBlocks } from './support/blocks.js';

const APP_URL = process.env.TEST_DATABASE_URL;
const OWNER_URL = process.env.TEST_DATABASE_MIGRATE_URL;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const FILE = 'aaaaaaaa-2222-4333-8444-555555555555';

describe.skipIf(!APP_URL)('saving a page that shows a file while it is locked (real Postgres)', () => {
  let owner: pg.Pool;
  let server: CollabServer;
  const tenantId = randomUUID();
  const userId = randomUUID();
  const spaceId = randomUUID();
  const pageId = randomUUID();

  beforeAll(async () => {
    if (!OWNER_URL) throw new Error('TEST_DATABASE_MIGRATE_URL must be set with TEST_DATABASE_URL');
    process.env.COLLAB_TOKEN_SECRET ??= 'a-test-secret-of-more-than-32-characters';
    owner = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
    initDb({ url: APP_URL!, max: 6 });
    server = createCollabServer({ collabTokenSecret: getCollabTokenSecret(), internalSecret: 'x'.repeat(40) });
    await getDb().insert(users).values({ id: userId, email: `store-${userId}@example.test`, name: 'Store', passwordHash: 'x' });
    await withTenantTx(tenantId, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: `store-${tenantId}`, slug: `store-${tenantId}` });
      await tx.insert(spaces).values({ id: spaceId, tenantId, name: 'S', slug: 's', createdBy: userId });
      await tx.insert(documents).values({ id: pageId, tenantId, spaceId, kind: 'page', title: 'Locked', createdByType: 'user', createdBy: userId });
      await tx.insert(pages).values({ documentId: pageId, tenantId, spaceId, slug: 'locked', ydocState: Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())) });
    });
  });

  afterAll(async () => {
    if (owner) {
      for (const table of ['page_files', 'page_pending_contributors', 'block_activity', 'jobs', 'pages', 'documents', 'document_changes', 'spaces']) {
        await owner.query(`DELETE FROM public.${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await owner.query('DELETE FROM public.tenants WHERE id = $1', [tenantId]);
      await owner.query('DELETE FROM public.users WHERE id = $1', [userId]);
      await owner.end();
    }
    await closeDb();
  });

  /** Locks the document as a snapshot does, lets `other` start, and goes on to the page row. */
  async function whileLocked<T>(other: () => Promise<T>): Promise<T> {
    let started!: Promise<T>;
    await withTenantTx(tenantId, async (tx) => {
      await lockDocument(tx, tenantId, pageId);
      started = other();
      started.catch(() => {});
      await sleep(700);
      await tx.update(pages).set({ hasText: true }).where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)));
    });
    return started;
  }

  it('what was typed is stored once the snapshot is done', async () => {
    const context = { tenantId, pageId, spaceId, actorType: 'user' as const, actorId: userId, quietSeconds: 120, readOnly: false };
    const session = await openTrustedDirectSession(server, `${tenantId}:${pageId}`, context);
    await whileLocked(() =>
      session.transact({ source: 'human', actorId: userId } as never, (doc) => writeBlocks(doc, [{ id: 'f', type: 'fileEmbed', props: { documentId: FILE, name: 'a' }, content: [], children: [] }]))
    );
    await session.close();
    const files = await withTenantTx(tenantId, (tx) => tx.select().from(pageFiles).where(eq(pageFiles.pageId, pageId)));
    expect(files.map((f) => f.fileId)).toEqual([FILE]);
  });

  it('listing the files of pages leaves a locked page for later', async () => {
    const old = () => withTenantTx(tenantId, (tx) => tx.update(pages).set({ filesListedAt: sql`now() - interval '1 day'`, liveUpdatedAt: sql`now()` }).where(eq(pages.documentId, pageId)));
    await old();
    expect(await whileLocked(() => withTenantTx(tenantId, (tx) => settlePageFiles(tx, tenantId, { pageIds: [pageId] })))).toBe(0);
    expect(await withTenantTx(tenantId, (tx) => settlePageFiles(tx, tenantId, { pageIds: [pageId] }))).toBe(1);
  });
});
