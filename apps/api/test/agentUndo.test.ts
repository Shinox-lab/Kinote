import { describe, test, expect } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { agents, documents, spaces, suggestions, versions, withTenantTx } from '@kinote/db';
import { useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { callTool, issueAgentToken } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

const short = (id: string) => id.replaceAll('-', '').slice(0, 8);
const HOUR = 3_600_000;

/** Stop and undo reverses everything an agent did since a time, not only its captures, and says so first. */
describe('stop and undo: direct changes', () => {
  const k = useCaptureKit();

  async function setup(w: CaptureWorld, alwaysReview = false, name = 'Booking bot') {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview }).where(eq(agents.id, agentId)));
    await k.post(w.headers, `/api/v1/spaces/${w.clients}/grants`, { principal_type: 'agent', principal_id: agentId, role: 'editor' });
    const { token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'capture', 'edit'] });
    const call = async (name: string, args: object) => {
      const res = await callTool(k.app, token, name, args);
      expect(res.isError, res.text).toBe(false);
      return res.text;
    };
    const created = (text: string) => /\(([0-9a-f]{8})\)/.exec(text)![1]!;
    const since = new Date(Date.now() - HOUR).toISOString();
    const preview = async () => {
      const res = await k.get(w.headers, `/api/v1/agents/${agentId}/stop-preview?since=${encodeURIComponent(since)}`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const stop = async () => {
      const res = await k.post(w.headers, `/api/v1/agents/${agentId}/stop`, { since });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    return { agentId, call, created, preview, stop };
  }
  const doc = async (w: CaptureWorld, id: string) =>
    (await withTenantTx(w.tenant.id, (tx) => tx.select().from(documents).where(eq(documents.id, id))))[0]!;
  const byShort = async (w: CaptureWorld, s: string) =>
    (await withTenantTx(w.tenant.id, (tx) => tx.select().from(documents).where(eq(documents.tenantId, w.tenant.id)))).find((d) => short(d.id) === s)!;
  const latest = async (w: CaptureWorld, id: string) =>
    (await withTenantTx(w.tenant.id, (tx) => tx.select().from(versions).where(eq(versions.documentId, id)).orderBy(desc(versions.number)).limit(1)))[0]!;
  const requireReview = (w: CaptureWorld) =>
    withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: true }).where(eq(spaces.id, w.clients)));

  test("a booking-app edit (delete the old page, create a new one) is put back: new page gone, old one searchable without review", async () => {
    const w = await k.world();
    const s = await setup(w);
    await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Topic edited' });
    const made = await s.call('kinote_create', { title: '29Sep', under: short(w.george), markdown: 'New hero video notes.' });
    const fresh = await byShort(w, s.created(made));
    expect((await doc(w, w.sep29)).archivedAt).not.toBeNull();
    await requireReview(w); // review applies now, but undo puts back what was already approved

    expect(await s.preview()).toMatchObject({ created: 1, deleted: 1, edited: 0, kept: 0 });
    const out = await s.stop();
    expect(out).toMatchObject({ created: 1, deleted: 1, kept: 0 });
    expect((await doc(w, fresh.id)).archivedAt).not.toBeNull();
    expect((await doc(w, w.sep29)).archivedAt).toBeNull();
    await w.run();
    expect((await latest(w, w.sep29)).status).toBe('indexed');
    expect((await doc(w, w.sep29)).parentId).toBe(w.george);
  });

  test('a page it edited goes back to the earlier text, searchable without review', async () => {
    const w = await k.world();
    const s = await setup(w);
    await s.call('kinote_edit', { page_id: short(w.george), edits: [{ after_block_id: null, markdown: 'Wrong line.' }] });
    expect(await k.pageText(w.tenant.id, w.george)).toContain('Wrong line.');
    await requireReview(w);
    expect(await s.preview()).toMatchObject({ edited: 1, created: 0 });
    expect(await s.stop()).toMatchObject({ edited: 1 });
    expect(await k.pageText(w.tenant.id, w.george)).toBe('George is a client. Launch is in November.');
    await w.run();
    expect((await latest(w, w.george)).status).toBe('indexed');
  });

  test('a page a person changed after the agent is kept and counted', async () => {
    const w = await k.world();
    const s = await setup(w);
    const fresh = await byShort(w, s.created(await s.call('kinote_create', { title: 'Prices', under: 'Clients', markdown: 'Ten dollars.' })));
    await w.run();
    await k.collab.replaceBlocks({
      tenantId: w.tenant.id,
      pageId: fresh.id,
      blocks: [{ id: 'p1', type: 'paragraph', props: {}, content: [{ type: 'text', text: 'Twelve dollars.', styles: {} }], children: [] }] as never,
      title: 'Prices',
      actor: { type: 'user', id: w.owner.userId },
      source: 'restore',
    } as never);
    expect((await k.post(w.headers, `/api/v1/pages/${fresh.id}/snapshot`)).statusCode).toBeLessThan(300);

    expect(await s.preview()).toMatchObject({ created: 0, kept: 1 });
    expect(await s.stop()).toMatchObject({ created: 0, kept: 1 });
    expect((await doc(w, fresh.id)).archivedAt).toBeNull();
  });

  test('pages it created are archived children first', async () => {
    const w = await k.world();
    const s = await setup(w);
    const parent = s.created(await s.call('kinote_create', { title: 'Services', under: 'Clients', markdown: 'What we do.' }));
    const child = s.created(await s.call('kinote_create', { title: 'Cleaning', under: parent, markdown: 'Teeth cleaning.' }));
    expect(await s.stop()).toMatchObject({ created: 2, kept: 0 });
    expect((await byShort(w, parent)).archivedAt).not.toBeNull();
    expect((await byShort(w, child)).archivedAt).not.toBeNull();
  });

  test('moves go back, its restores are archived again, its suggestions are withdrawn', async () => {
    const w = await k.world();
    const s = await setup(w);
    const extra = (await k.post(w.headers, '/api/v1/pages', { space_id: w.clients, parent_id: null, title: 'Old notes', slug: 'old-notes', markdown: 'Old.' })).json().id as string;
    await k.post(w.headers, `/api/v1/pages/${extra}/snapshot`);
    expect((await k.post(w.headers, `/api/v1/pages/${extra}/archive`)).statusCode).toBe(200);

    await s.call('kinote_move', { page_id: short(w.sep29), under: 'Clients' });
    await s.call('kinote_restore', { page_id: short(extra) });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: true }).where(eq(agents.id, s.agentId)));
    await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Not needed' });

    expect(await s.preview()).toMatchObject({ moved: 1, restored: 1, suggestions: 1 });
    expect(await s.stop()).toMatchObject({ moved: 1, restored: 1, suggestions: 1 });
    expect((await doc(w, w.sep29)).parentId).toBe(w.george);
    expect((await doc(w, extra)).archivedAt).not.toBeNull();
    const [sug] = await withTenantTx(w.tenant.id, (tx) =>
      tx.select().from(suggestions).where(and(eq(suggestions.documentId, w.sep29), eq(suggestions.proposedBy, s.agentId)))
    );
    expect(sug!.status).toBe('withdrawn');
  });

  test('files it replaced are listed, not undone', async () => {
    const w = await k.world();
    const s = await setup(w);
    const fileId = await k.upload(w.headers, w.clients, 'prices.csv', 'a,b\n1,2\n');
    await w.run();
    await s.call('kinote_replace', { page_id: fileId, base_version: 1, content_text: 'a,b\n1,3\n' });
    const p = await s.preview();
    expect(p.filesNotUndone).toEqual([{ id: fileId, title: 'prices.csv' }]);
    expect(p.edited).toBe(0);
    expect((await s.stop()).filesNotUndone).toEqual([{ id: fileId, title: 'prices.csv' }]);
    expect((await latest(w, fileId)).number).toBe(2);
  });

  test('a second run has nothing left to undo', async () => {
    const w = await k.world();
    const s = await setup(w);
    await s.call('kinote_create', { title: 'Prices', under: 'Clients', markdown: 'Ten dollars.' });
    await s.call('kinote_edit', { page_id: short(w.george), edits: [{ after_block_id: null, markdown: 'Wrong line.' }] });
    await s.call('kinote_move', { page_id: short(w.sep29), under: 'Clients' });
    const first = await s.preview();
    expect(first).toMatchObject({ created: 1, edited: 1, moved: 1 });
    expect(await s.stop()).toMatchObject({ created: first.created, edited: first.edited, deleted: first.deleted, kept: first.kept });
    expect(await s.preview()).toMatchObject({ captures: 0, created: 0, edited: 0, deleted: 0, moved: 0, restored: 0, suggestions: 0, kept: 0, filesNotUndone: [] });
  });

  const personEdit = async (w: CaptureWorld, pageId: string, text: string) => {
    await k.collab.replaceBlocks({
      tenantId: w.tenant.id,
      pageId,
      blocks: [{ id: 'p1', type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] }] as never,
      title: 'George',
      actor: { type: 'user', id: w.owner.userId },
      source: 'restore',
    } as never);
    expect((await k.post(w.headers, `/api/v1/pages/${pageId}/snapshot`)).statusCode).toBeLessThan(300);
  };

  test('a page it edited and then deleted comes back with the earlier text', async () => {
    const w = await k.world();
    const s = await setup(w);
    const before = await k.pageText(w.tenant.id, w.sep29);
    await s.call('kinote_edit', { page_id: short(w.sep29), edits: [{ after_block_id: null, markdown: 'Wrong prices.' }] });
    await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Tidying' });
    expect(await s.preview()).toMatchObject({ edited: 1, deleted: 1, kept: 0 });
    expect(await s.stop()).toMatchObject({ edited: 1, deleted: 1, kept: 0 });
    expect((await doc(w, w.sep29)).archivedAt).toBeNull();
    expect(await k.pageText(w.tenant.id, w.sep29)).toBe(before);
    await w.run();
    expect((await latest(w, w.sep29)).status).toBe('indexed');
  });

  test('a page it moved and then deleted comes back where it was', async () => {
    const w = await k.world();
    const s = await setup(w);
    await s.call('kinote_move', { page_id: short(w.sep29), under: 'Clients' });
    await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Tidying' });
    expect(await s.stop()).toMatchObject({ moved: 1, deleted: 1 });
    expect((await doc(w, w.sep29)).parentId).toBe(w.george);
  });

  test("a deleted page whose last version was waiting comes back waiting, not searchable", async () => {
    const w = await k.world();
    const held = await setup(w, true, 'Careful bot');
    await held.call('kinote_edit', { page_id: short(w.sep29), edits: [{ after_block_id: null, markdown: 'Unapproved line.' }] });
    expect((await latest(w, w.sep29)).status).toBe('pending_review');
    const s = await setup(w, false, 'Booking bot');
    await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Tidying' });
    expect(await s.stop()).toMatchObject({ deleted: 1 });
    expect((await doc(w, w.sep29)).archivedAt).toBeNull();
    await w.run();
    expect((await latest(w, w.sep29)).status).toBe('pending_review');
  });

  test("a person's change between two of its edits is kept", async () => {
    const w = await k.world();
    const s = await setup(w);
    await s.call('kinote_edit', { page_id: short(w.george), edits: [{ after_block_id: null, markdown: 'Agent line one.' }] });
    await w.run();
    await personEdit(w, w.george, 'A person rewrote this.');
    await s.call('kinote_edit', { page_id: short(w.george), edits: [{ after_block_id: null, markdown: 'Agent line two.' }] });
    expect(await s.preview()).toMatchObject({ edited: 0, kept: 1 });
    expect(await s.stop()).toMatchObject({ edited: 0, kept: 1 });
    expect(await k.pageText(w.tenant.id, w.george)).toContain('A person rewrote this.');
  });

  test('after a stop, its captures are not counted again', async () => {
    const w = await k.world();
    const s = await setup(w);
    await s.call('kinote_capture', { text: 'George launch moved to December.' });
    await w.run();
    expect((await s.preview()).captures).toBe(1);
    await s.stop();
    expect((await s.preview()).captures).toBe(0);
  });
});
