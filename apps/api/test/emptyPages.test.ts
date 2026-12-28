import { describe, test, beforeAll, afterEach, afterAll, expect } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { chunks, documents, pages, versions, withTenantTx } from '@kinote/db';
import { DeterministicEmbeddingProvider, DeterministicPlacementModel, takePageSnapshot } from '@kinote/core';
import { collabSettle, type CollabServer } from '../../collab/src/server.js';
import { startCollabServer } from '../../collab/test/support/wsClient.js';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { InProcessCollabClient } from './support/inProcessCollab.js';
import { bootstrapTenant, buildTestApp, useTestDb } from './support/testkit.js';

type Headers = Record<string, string>;

/**
 * A page with nothing on it is a plain folder: it has no state to worry about, in any space. Emptying a page that had
 * text takes the old text out of search, as deleting the page would.
 */
describe('pages with nothing on them', () => {
  let server: CollabServer;
  let collab: InProcessCollabClient;
  let app: ReturnType<typeof buildTestApp>;
  const placementModel = new DeterministicPlacementModel();
  const embeddingProvider = new DeterministicEmbeddingProvider();

  beforeAll(async () => {
    ({ server } = await startCollabServer(undefined, { debounceMs: 60_000, maxDebounceMs: 60_000 }));
    collab = new InProcessCollabClient(server);
    app = buildTestApp({ collab, embeddingProvider });
  });
  useTestDb();
  afterEach(async () => collabSettle(server));
  afterAll(async () => server.server.destroy());

  const post = (headers: Headers, url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, headers, payload: payload as never });
  const get = async (headers: Headers, url: string) => {
    const res = await app.inject({ method: 'GET', url, headers });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };

  async function world() {
    const { tenant, owner, headers } = await bootstrapTenant(app, { name: 'Care Co', slug: 'care-co' });
    const run = () => runPendingJobsForTenant(tenant.id, { collab, placementModel, embeddingProvider });
    const space = async (slug: string, review: boolean) => (await post(headers, '/api/v1/spaces', { name: slug, slug, review_required: review })).json().id as string;
    const open = await space('team', false);
    const held = await space('clients', true);
    const page = async (spaceId: string, title: string, markdown = '') => {
      const res = await post(headers, '/api/v1/pages', { space_id: spaceId, title, slug: title.toLowerCase(), markdown });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().id as string;
    };
    const write = (pageId: string, title: string, text: string) =>
      collab.replaceBlocks({
        tenantId: tenant.id,
        pageId,
        blocks: [{ id: 'p1', type: 'paragraph', props: {}, content: text ? [{ type: 'text', text, styles: {} }] : [], children: [] }],
        title,
        actor: { type: 'user', id: owner.userId },
        source: 'restore',
      });
    // What the page does by itself a little after typing stops.
    const quiet = async (pageId: string) => {
      const made = await takePageSnapshot({ tenantId: tenant.id, pageId, reason: 'quiet', actorType: 'user', actorId: owner.userId, manual: false });
      await run();
      return made;
    };
    const node = async (spaceId: string, id: string) => (await get(headers, `/api/v1/spaces/${spaceId}/tree`)).nodes.find((n: { id: string }) => n.id === id);
    const stored = (id: string) =>
      withTenantTx(tenant.id, async (tx) => ({
        doc: (await tx.select().from(documents).where(eq(documents.id, id)))[0]!,
        page: (await tx.select().from(pages).where(eq(pages.documentId, id)))[0]!,
        versions: await tx.select().from(versions).where(eq(versions.documentId, id)).orderBy(desc(versions.number)),
        chunks: await tx.select({ id: chunks.id }).from(chunks).where(and(eq(chunks.tenantId, tenant.id), eq(chunks.documentId, id))),
      }));
    return { tenant, headers, open, held, page, write, quiet, node, stored };
  }

  test('a new folder has no dot, needs nobody and waits for no review, whatever the space asks for', async () => {
    const w = await world();
    for (const spaceId of [w.open, w.held]) {
      const folder = await w.page(spaceId, `Folder-${spaceId.slice(0, 4)}`);
      expect(await w.node(spaceId, folder)).toMatchObject({ hasText: false, attention: null });
      expect((await get(w.headers, `/api/v1/pages/${folder}?meta=1`)).badge).toBe('Saved');
    }
    const written = await w.page(w.held, 'Written', 'Some words.');
    expect(await w.node(w.held, written)).toMatchObject({ hasText: true, attention: 'editing' });
    expect((await get(w.headers, '/api/v1/attention')).map((i: { reason: string; document: { title: string } }) => [i.reason, i.document.title])).toEqual([['unindexed', 'Written']]);
  });

  test('writing on a folder makes it a page', async () => {
    const w = await world();
    const folder = await w.page(w.open, 'Folder');
    await w.write(folder, 'Folder', 'Opening hours.');
    expect((await w.stored(folder)).page.hasText).toBe(true);
    expect(await w.node(w.open, folder)).toMatchObject({ hasText: true });
  });

  test('emptying a page takes its old text out of search, without approval', async () => {
    const w = await world();
    const id = await w.page(w.open, 'Prices', 'Ten dollars.');
    await w.quiet(id);
    expect((await w.stored(id)).chunks.length).toBeGreaterThan(0);

    await w.write(id, 'Prices', '');
    expect(await w.quiet(id)).toBeNull();
    const after = await w.stored(id);
    expect(after.chunks).toEqual([]);
    expect(after.doc.indexedVersionId).toBeNull();
    expect(after.page).toMatchObject({ hasText: false, liveChangedSinceSnapshot: false });
    expect(after.versions.map((v) => [v.status, v.withdrawnFrom])).toEqual([['withdrawn', 'indexed']]);
    expect(await w.node(w.open, id)).toMatchObject({ hasText: false, attention: null });
    expect(await get(w.headers, '/api/v1/attention')).toEqual([]);
    expect((await get(w.headers, `/api/v1/pages/${id}?meta=1`)).badge).toBe('Saved');
  });

  test('the same words typed again go back into search', async () => {
    const w = await world();
    const id = await w.page(w.open, 'Prices', 'Ten dollars.');
    await w.quiet(id);
    await w.write(id, 'Prices', '');
    await w.quiet(id);
    await w.write(id, 'Prices', 'Ten dollars.');
    await w.quiet(id);
    const after = await w.stored(id);
    expect(after.versions[0]).toMatchObject({ number: 2, status: 'indexed' });
    expect(after.chunks.length).toBeGreaterThan(0);
  });

  test('text waiting for review stops waiting when the page is emptied', async () => {
    const w = await world();
    const id = await w.page(w.held, 'Prices', 'Ten dollars.');
    await w.quiet(id);
    expect((await get(w.headers, '/api/v1/reviews')).length ?? 1).toBeGreaterThan(0);
    await w.write(id, 'Prices', '');
    await w.quiet(id);
    expect((await w.stored(id)).versions.map((v) => [v.status, v.withdrawnFrom])).toEqual([['withdrawn', 'pending_review']]);
    expect(await w.node(w.held, id)).toMatchObject({ attention: null });
  });

  test('what a reviewer took out does not come back by itself', async () => {
    const w = await world();
    const id = await w.page(w.open, 'Prices', 'Ten dollars.');
    await w.quiet(id);
    expect((await post(w.headers, `/api/v1/pages/${id}/withdraw`)).statusCode).toBe(200);
    await w.write(id, 'Prices', '');
    await w.quiet(id);
    await w.write(id, 'Prices', 'Ten dollars.');
    await w.quiet(id);
    expect((await w.stored(id)).versions.map((v) => v.status)).toEqual(['withdrawn']);
  });

  test('pages saved before this was kept are worked out when first listed', async () => {
    const w = await world();
    const folder = await w.page(w.open, 'Folder');
    const written = await w.page(w.open, 'Written', 'Words.');
    await withTenantTx(w.tenant.id, (tx) => tx.update(pages).set({ hasText: null }).where(eq(pages.tenantId, w.tenant.id)));
    // The tree is cached: any change drops it.
    await w.page(w.open, 'Another');
    expect(await w.node(w.open, folder)).toMatchObject({ hasText: false });
    expect(await w.node(w.open, written)).toMatchObject({ hasText: true });
    expect((await w.stored(folder)).page.hasText).toBe(false);
  });
});
