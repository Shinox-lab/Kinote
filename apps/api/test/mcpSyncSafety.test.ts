import { describe, expect, test } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { agents, documents, spaces, suggestions, versions, withTenantTx } from '@kinote/db';
import { useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { callToolFull, issueAgentToken } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

const short = (id: string) => id.replaceAll('-', '').slice(0, 8);
const TEXT = 'George is a client. Launch is in November.';

/** What makes create, delete and restore safe for a program that retries and keeps its own copy. */
describe('create, delete and restore for a program that keeps a copy', () => {
  const k = useCaptureKit();

  async function setup(w: CaptureWorld, opts: { alwaysReview?: boolean } = {}) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: 'Sync bot' });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: opts.alwaysReview ?? false }).where(eq(agents.id, agentId)));
    await k.post(w.headers, `/api/v1/spaces/${w.clients}/grants`, { principal_type: 'agent', principal_id: agentId, role: 'editor' });
    const { token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'edit'] });
    const call = async (name: string, args: object) => {
      const res = await callToolFull(k.app, token, name, args);
      return { ...res, structured: res.structured as Record<string, any> | undefined };
    };
    return { agentId, call };
  }
  const versionsOf = (w: CaptureWorld, id: string) => withTenantTx(w.tenant.id, (tx) => tx.select().from(versions).where(eq(versions.documentId, id)).orderBy(desc(versions.number)));
  const docOf = async (w: CaptureWorld, id: string) => (await withTenantTx(w.tenant.id, (tx) => tx.select().from(documents).where(eq(documents.id, id))))[0]!;
  const requireReview = (w: CaptureWorld) => withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: true }).where(eq(spaces.id, w.clients)));
  const type = (w: CaptureWorld, text: string) =>
    k.collab.applyBlockOps({
      tenantId: w.tenant.id, pageId: w.george, actor: { type: 'user', id: w.owner.userId }, source: 'human',
      ops: [{ op: 'insert_after', after: null, blocks: [{ id: crypto.randomUUID(), type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] }] }],
    });

  describe('kinote_create client_ref', () => {
    const topic = { title: 'Botox prices', under: 'Clients', markdown: 'From $10.', client_ref: 'topic-42' };

    test('a retry answers the page the first call made', async () => {
      const w = await k.world();
      const s = await setup(w);
      const first = await s.call('kinote_create', topic);
      expect(first.structured).toMatchObject({ created: true, version: 1, state: 'indexing' });
      await w.run();
      const again = await s.call('kinote_create', topic);
      expect(again.isError, again.text).toBe(false);
      expect(again.structured).toMatchObject({ page_id: first.structured!.page_id, created: false, title: 'Botox prices', version: 1, state: 'searchable' });
      expect(again.text).toContain('Already created');
      expect(await withTenantTx(w.tenant.id, (tx) => tx.select().from(documents).where(eq(documents.title, 'Botox prices')))).toHaveLength(1);
    });

    test('two calls at once make one page', async () => {
      const w = await k.world();
      const s = await setup(w);
      const both = await Promise.all([s.call('kinote_create', topic), s.call('kinote_create', topic)]);
      expect(both.map((r) => r.isError), both.map((r) => r.text).join('\n')).toEqual([false, false]);
      expect(both.map((r) => r.structured!.created).sort()).toEqual([false, true]);
      expect(both[0]!.structured!.page_id).toBe(both[1]!.structured!.page_id);
    });

    test("another agent's same reference is another page, and calls without one always make a page", async () => {
      const w = await k.world();
      const a = await setup(w);
      const b = await setup(w);
      const { client_ref: _ref, ...plain } = topic;
      const ids = [];
      for (const [s, args] of [[a, topic], [b, topic], [a, plain], [a, plain]] as const) ids.push((await s.call('kinote_create', args)).structured!.page_id);
      expect(new Set(ids).size).toBe(4);
    });

    test('a retry whose first call stopped before saving gets its version', async () => {
      const w = await k.world();
      const s = await setup(w);
      const made = await s.call('kinote_create', topic);
      const id = made.structured!.page_id;
      await withTenantTx(w.tenant.id, async (tx) => {
        await tx.update(documents).set({ latestVersionId: null }).where(eq(documents.id, id));
        await tx.delete(versions).where(eq(versions.documentId, id));
      });
      expect((await s.call('kinote_create', topic)).structured).toMatchObject({ page_id: id, created: false, version: 1, state: 'indexing' });
    });

    test('a page deleted since is not made again', async () => {
      const w = await k.world();
      const s = await setup(w);
      const id = (await s.call('kinote_create', topic)).structured!.page_id;
      await s.call('kinote_delete', { page_id: id, reason: 'Old' });
      const res = await s.call('kinote_create', topic);
      expect(res.isError).toBe(true);
      expect(res.text).toBe(`The page made with this client_ref (${short(id)}) is deleted. Bring it back with kinote_restore, or use a new client_ref for a new page.`);
    });
  });

  describe('kinote_delete base_version', () => {
    test('deletes the version it names', async () => {
      const w = await k.world();
      const s = await setup(w);
      expect((await s.call('kinote_delete', { page_id: w.sep29, reason: 'Old', base_version: 1 })).structured).toMatchObject({ result: 'deleted' });
      expect((await docOf(w, w.sep29)).archivedAt).not.toBeNull();
    });

    test('a page changed since stays, typing included, and the current text comes back', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.call('kinote_move', { page_id: w.sep29, under: 'Clients' });
      await type(w, 'Still needed.');
      const res = await s.call('kinote_delete', { page_id: w.george, reason: 'Old', base_version: 1 });
      expect(res.isError).toBe(true);
      expect(res.structured).toEqual({ page_id: w.george, error: 'version_conflict', current: { version: 2, title: 'Client - George', markdown: `Still needed.\n\n${TEXT}` } });
      expect((await docOf(w, w.george)).archivedAt).toBeNull();
      expect(await withTenantTx(w.tenant.id, (tx) => tx.select().from(suggestions))).toHaveLength(0);
    });

    test('without base_version it deletes as before', async () => {
      const w = await k.world();
      const s = await setup(w);
      expect((await s.call('kinote_delete', { page_id: w.sep29, reason: 'Old' })).structured).toMatchObject({ result: 'deleted' });
    });
  });

  describe('restoring a page', () => {
    test('that was in search puts it back, with its new version number', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.call('kinote_delete', { page_id: w.sep29, reason: 'Old' });
      const res = await s.call('kinote_restore', { page_id: w.sep29 });
      expect(res.structured).toMatchObject({ page_id: w.sep29, state: 'indexing', version: 2, review_id: null });
      expect(res.text).toBe('Restored "29Sep" under "Client - George". It is searchable again in a moment.');
      await w.run();
      expect((await docOf(w, w.sep29)).indexedVersionId).not.toBeNull();
    });

    test('by a person does the same', async () => {
      const w = await k.world();
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/archive`)).statusCode).toBe(200);
      const res = await k.post(w.headers, `/api/v1/pages/${w.sep29}/restore`);
      expect(res.statusCode, res.body).toBe(200);
      expect((await versionsOf(w, w.sep29))[0]).toMatchObject({ number: 2, status: 'indexing', reason: 'restore', createdByType: 'user' });
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/restore`)).statusCode).toBe(200);
      expect(await versionsOf(w, w.sep29)).toHaveLength(2);
    });

    test('stays out of search where changes need review', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.call('kinote_delete', { page_id: w.sep29, reason: 'Old' });
      await requireReview(w);
      const res = await s.call('kinote_restore', { page_id: w.sep29 });
      expect(res.structured).toMatchObject({ state: 'withdrawn', version: 1 });
      expect(res.text).toContain('It waits for review before it is searchable again.');
    });

    test('by an agent whose changes always wait stays out of search', async () => {
      const w = await k.world();
      const strict = await setup(w, { alwaysReview: true });
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/archive`)).statusCode).toBe(200);
      expect((await strict.call('kinote_restore', { page_id: w.sep29 })).structured).toMatchObject({ state: 'withdrawn' });
    });

    test('whose last change nobody approved never gets it into search that way', async () => {
      const w = await k.world();
      const strict = await setup(w, { alwaysReview: true });
      expect((await strict.call('kinote_replace_page', { page_id: w.sep29, base_version: 1, markdown: 'Not approved.' })).structured).toMatchObject({ state: 'waiting_for_review' });
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/archive`)).statusCode).toBe(200);
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/restore`)).statusCode).toBe(200);
      expect((await versionsOf(w, w.sep29)).map((v) => v.status)).toEqual(['withdrawn', 'withdrawn']);
    });

    test('someone took out of search before deleting stays out', async () => {
      const w = await k.world();
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/withdraw`)).statusCode).toBe(200);
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/archive`)).statusCode).toBe(200);
      expect((await k.post(w.headers, `/api/v1/pages/${w.sep29}/restore`)).statusCode).toBe(200);
      expect((await versionsOf(w, w.sep29))[0]).toMatchObject({ number: 1, status: 'withdrawn' });
    });
  });
});
