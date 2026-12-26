import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { agents, auditEvents, documentChanges, spaces, versions, withTenantTx } from '@kinote/db';
import { pruneDocumentChanges } from '../../worker/src/changesPrune.js';
import { useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { callToolFull, issueAgentToken } from './support/mcpkit.js';
import { uploadRequest } from './support/multipart.js';
import { createAgent } from './support/testkit.js';

interface Change {
  type: string;
  kind: 'page' | 'file';
  page_id: string;
  title: string | null;
  parent_id: string | null;
  folder: string | null;
  version: number | null;
  state: string;
  error: string | null;
  at: string;
  by: string;
}

/** What changed since the caller last asked, for a program that keeps its own copy. */
describe('kinote_changes', () => {
  const k = useCaptureKit();

  async function setup(w: CaptureWorld, opts: { role?: 'viewer' | 'editor'; space?: string } = {}) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: 'Sync bot' });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: false }).where(eq(agents.id, agentId)));
    const grant = (space: string, role = opts.role ?? 'editor') => k.post(w.headers, `/api/v1/spaces/${space}/grants`, { principal_type: 'agent', principal_id: agentId, role });
    await grant(opts.space ?? w.clients);
    const { token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'edit'] });
    const call = async (name: string, args: object) => {
      const res = await callToolFull(k.app, token, name, args);
      return { ...res, structured: res.structured as Record<string, any> | undefined };
    };
    const poll = async (cursor: string | null, limit?: number) => {
      const res = await call('kinote_changes', { cursor, ...(limit ? { limit } : {}) });
      expect(res.isError, res.text).toBe(false);
      return res.structured as { changes: Change[]; next_cursor: string; has_more: boolean };
    };
    /** Reads to the end; the changes in order and the cursor to go on from. */
    const drain = async (cursor: string | null, limit?: number) => {
      const changes: Change[] = [];
      for (;;) {
        const page = await poll(cursor, limit);
        changes.push(...page.changes);
        cursor = page.next_cursor;
        if (!page.has_more) return { changes, cursor };
      }
    };
    return { agentId, call, poll, drain, grant };
  }
  const type = (w: CaptureWorld, text: string) =>
    k.collab.applyBlockOps({
      tenantId: w.tenant.id, pageId: w.george, actor: { type: 'user', id: w.owner.userId }, source: 'human',
      ops: [{ op: 'insert_after', after: null, blocks: [{ id: randomUUID(), type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children: [] }] }],
    });
  const ok = async (res: Promise<{ statusCode: number; body: string }>) => {
    const r = await res;
    expect(r.statusCode, r.body).toBeLessThan(300);
    return r;
  };
  const brief = (changes: Change[]) => changes.map((c) => `${c.type} ${c.title} ${c.by}`);

  describe('the first call', () => {
    test('lists everything as it is now, in parts, then goes on from there', async () => {
      const w = await k.world();
      const s = await setup(w);
      const first = await s.poll(null, 1);
      expect(first).toMatchObject({ has_more: true });
      expect(first.changes).toHaveLength(1);
      const { changes, cursor } = await s.drain(first.next_cursor, 1);
      const all = [...first.changes, ...changes];
      expect(all.map((c) => c.type)).toEqual(['listed', 'listed']);
      expect(all.find((c) => c.page_id === w.sep29)).toMatchObject({
        kind: 'page', title: '29Sep', parent_id: w.george, folder: w.george, version: 1, state: 'searchable', error: null, by: 'person',
      });
      expect(all.find((c) => c.page_id === w.george)).toMatchObject({ parent_id: null, folder: null });
      expect(await s.poll(cursor)).toMatchObject({ changes: [], has_more: false });
    });

    test('a page changed while the list is being read is not missed', async () => {
      const w = await k.world();
      const s = await setup(w);
      const first = await s.poll(null, 1);
      await ok(k.patch(w.headers, `/api/v1/pages/${first.changes[0]!.page_id}`, { title: 'Renamed meanwhile' }));
      const { cursor } = await s.drain(first.next_cursor, 1);
      expect(brief((await s.drain(cursor)).changes)).toContain('renamed Renamed meanwhile person');
    });

    test('leaves out deleted pages and the Inbox', async () => {
      const w = await k.world();
      const s = await setup(w);
      await ok(k.post(w.headers, `/api/v1/pages/${w.sep29}/archive`));
      await ok(k.post(w.headers, '/api/v1/pages', { space_id: w.inbox, parent_id: null, title: 'Private', slug: 'private', markdown: 'x' }));
      expect((await s.drain(null)).changes.map((c) => c.page_id)).toEqual([w.george]);
    });
  });

  describe('what people and programs do', () => {
    test('an edit names the page, its new version and that a person made it', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      await type(w, 'Moved to December.');
      await ok(k.post(w.headers, `/api/v1/pages/${w.george}/snapshot`));
      const saved = await s.drain(cursor);
      expect(saved.changes).toMatchObject([{ type: 'edited', page_id: w.george, version: 2, state: 'indexing', by: 'person' }]);
      expect(Math.abs(Date.parse(saved.changes[0]!.at) - Date.now())).toBeLessThan(60_000);
      await w.run();
      expect((await s.drain(saved.cursor)).changes).toMatchObject([{ type: 'state_changed', page_id: w.george, version: 2, state: 'searchable', by: 'person' }]);
    });

    test("the caller's own changes say this_agent, another agent's say other", async () => {
      const w = await k.world();
      const [a, b] = [await setup(w), await setup(w)];
      const start = (await a.drain(null)).cursor;
      const bStart = (await b.drain(null)).cursor;
      const made = await a.call('kinote_create', { title: 'Prices', under: 'Clients', markdown: 'From $10.' });
      await a.call('kinote_replace_page', { page_id: made.structured!.page_id, base_version: 1, title: 'New prices', markdown: 'From $12.' });
      const mine = (await a.drain(start)).changes;
      expect(new Set(mine.map((c) => c.type))).toEqual(new Set(['created', 'edited', 'renamed']));
      expect(mine.every((c) => c.by === 'this_agent'), JSON.stringify(brief(mine))).toBe(true);
      expect((await b.drain(bStart)).changes.every((c) => c.by === 'other')).toBe(true);
    });

    test('a version a person and the agent both wrote says person', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      await type(w, 'Typed by a person.');
      const read = await s.call('kinote_read', { page_id: w.george, level: 'full' });
      const block = /\[([0-9a-f]{8})\] George is/.exec(read.text)![1]!;
      const edit = await s.call('kinote_edit', { page_id: w.george, edits: [{ block_id: block, old: 'November', new: 'December' }] });
      expect(edit.isError, edit.text).toBe(false);
      const edited = (await s.drain(cursor)).changes.filter((c) => c.type === 'edited');
      expect(edited.length).toBeGreaterThan(0);
      expect(edited.every((c) => c.by === 'person'), JSON.stringify(edited)).toBe(true);
    });

    test('rename, move, delete and restore', async () => {
      const w = await k.world();
      const s = await setup(w);
      let { cursor } = await s.drain(null);
      const step = async (url: string, body: object, method: 'post' | 'patch' = 'post') => {
        await ok(k[method](w.headers, url, body));
        const out = await s.drain(cursor);
        cursor = out.cursor;
        return out.changes;
      };
      expect(await step(`/api/v1/pages/${w.sep29}`, { title: '30Sep' }, 'patch')).toMatchObject([{ type: 'renamed', title: '30Sep', by: 'person' }]);
      expect(await step(`/api/v1/pages/${w.sep29}/move`, { target_space_id: w.clients, target_parent_id: null })).toMatchObject([
        { type: 'moved', page_id: w.sep29, parent_id: null, folder: null, by: 'person' },
      ]);
      const gone = await step(`/api/v1/pages/${w.sep29}/archive`, {});
      expect(gone.find((c) => c.type === 'deleted')).toMatchObject({ page_id: w.sep29, title: '30Sep', state: 'deleted', by: 'person' });
      expect(gone.every((c) => c.state === 'deleted')).toBe(true);
      const back = await step(`/api/v1/pages/${w.sep29}/restore`, {});
      expect(back.find((c) => c.type === 'restored')).toMatchObject({ page_id: w.sep29, by: 'person' });
      expect(back.some((c) => c.type === 'deleted')).toBe(false);
    });

    test('a change held for review, then refused by a person', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      await withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: true }).where(eq(spaces.id, w.clients)));
      await s.call('kinote_replace_page', { page_id: w.george, base_version: 1, markdown: 'Held.' });
      const held = await s.drain(cursor);
      expect(held.changes).toMatchObject([{ type: 'edited', state: 'waiting_for_review', by: 'this_agent' }]);
      const [pending] = await withTenantTx(w.tenant.id, (tx) => tx.select().from(versions).where(eq(versions.status, 'pending_review')));
      await ok(k.post(w.headers, `/api/v1/versions/${pending!.id}/reject`, { review_note: 'No.' }));
      expect((await s.drain(held.cursor)).changes).toMatchObject([{ type: 'state_changed', state: 'rejected', by: 'person' }]);
    });

    test('a file says when its text could not be read, and why', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      const res = await ok(k.app.inject(uploadRequest('/api/v1/files', w.headers, { name: 'menu.txt', data: 'Facial $90.' }, { space_id: w.clients, parent_id: w.george })));
      const id = JSON.parse(res.body).document.id as string;
      const up = await s.drain(cursor);
      expect(up.changes).toMatchObject([{ type: 'created', kind: 'file', page_id: id, title: 'menu.txt', folder: w.george, version: 1, state: 'indexing', error: null, by: 'person' }]);
      await withTenantTx(w.tenant.id, (tx) => tx.update(versions).set({ status: 'failed', error: 'The file is damaged.' }).where(eq(versions.documentId, id)));
      expect((await s.drain(up.cursor)).changes).toMatchObject([{ type: 'state_changed', page_id: id, state: 'failed', error: 'The file is damaged.' }]);
    });
  });

  describe('what the caller may see', () => {
    test('a page moved out of its spaces is deleted for it, without a title, and created when it comes back', async () => {
      const w = await k.world();
      const s = await setup(w);
      const other = (await ok(k.post(w.headers, '/api/v1/spaces', { name: 'Private room', slug: 'private-room' }))) as unknown as { json(): { id: string } };
      const secret = other.json().id;
      const { cursor } = await s.drain(null);
      await ok(k.post(w.headers, `/api/v1/pages/${w.sep29}/move`, { target_space_id: secret, target_parent_id: null }));
      await ok(k.patch(w.headers, `/api/v1/pages/${w.sep29}`, { title: 'Secret title' }));
      const out = await s.drain(cursor);
      expect(out.changes).toMatchObject([{ type: 'deleted', page_id: w.sep29, title: null, parent_id: null, folder: null, version: null, state: 'deleted', error: null }]);
      expect(JSON.stringify(out.changes)).not.toContain('Secret');
      await ok(k.post(w.headers, `/api/v1/pages/${w.sep29}/move`, { target_space_id: w.clients, target_parent_id: null }));
      expect((await s.drain(out.cursor)).changes).toMatchObject([{ type: 'created', page_id: w.sep29, title: 'Secret title' }]);
    });

    test('nothing of a space it cannot read, and nothing of another workspace', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      await ok(k.post(w.headers, '/api/v1/pages', { space_id: w.inbox, parent_id: null, title: 'Private', slug: 'private', markdown: 'x' }));
      const other = await k.world('other-co');
      await ok(k.patch(other.headers, `/api/v1/pages/${other.george}`, { title: 'Elsewhere' }));
      expect((await s.drain(cursor)).changes).toEqual([]);
      const theirs = await setup(other);
      const wrong = await theirs.call('kinote_changes', { cursor });
      expect(wrong).toMatchObject({ isError: true, structured: { error: 'cursor_expired' } });
    });

    test('when the spaces it can read change, it is told to start again', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      const more = (await k.post(w.headers, '/api/v1/spaces', { name: 'More', slug: 'more' })).json().id as string;
      await s.grant(more);
      expect(await s.call('kinote_changes', { cursor })).toMatchObject({ isError: true, structured: { error: 'cursor_expired' } });
    });

    test('a viewer key can follow changes too', async () => {
      const w = await k.world();
      const s = await setup(w, { role: 'viewer' });
      const { cursor } = await s.drain(null);
      await ok(k.patch(w.headers, `/api/v1/pages/${w.george}`, { title: 'George' }));
      expect(brief((await s.drain(cursor)).changes)).toEqual(['renamed George person']);
    });
  });

  describe('the cursor', () => {
    test('the same cursor gives the same changes again, and small parts add up to all of them', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      for (const title of ['A', 'B', 'C', 'D', 'E']) await ok(k.patch(w.headers, `/api/v1/pages/${w.george}`, { title }));
      const whole = await s.poll(cursor);
      expect(whole.changes).toHaveLength(5);
      expect((await s.poll(cursor)).changes).toEqual(whole.changes);
      expect((await s.drain(cursor, 2)).changes).toEqual(whole.changes);
      const part = await s.poll(cursor, 2);
      expect(part).toMatchObject({ has_more: true });
      expect(part.changes).toHaveLength(2);
    });

    test('a cursor of 90 days ago, one from before a restored backup, and one Kinote did not make', async () => {
      const w = await k.world();
      const s = await setup(w);
      const { cursor } = await s.drain(null);
      const changed = (values: object) => {
        const c = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as object;
        return Buffer.from(JSON.stringify({ ...c, ...values })).toString('base64url');
      };
      for (const old of [changed({ t: Date.now() - 90 * 86_400_000 - 1000 }), changed({ x: '999999999999' })]) {
        const res = await s.call('kinote_changes', { cursor: old });
        expect(res).toMatchObject({ isError: true, structured: { error: 'cursor_expired' } });
        expect(res.text).toContain('null');
      }
      for (const bad of ['nonsense', changed({ x: "1'; DROP" }), changed({ i: 'x' }), changed({ x: undefined }), changed({ x: '99999999999999999999999999' })]) {
        const res = await s.call('kinote_changes', { cursor: bad });
        expect(res.isError, bad).toBe(true);
        expect(res.text).toContain('cursor');
        expect(res.text).not.toContain('Something went wrong');
      }
    });

    test('changes older than 91 days are cleared, newer ones stay', async () => {
      const w = await k.world();
      const count = () => withTenantTx(w.tenant.id, async (tx) => (await tx.select().from(documentChanges)).length);
      const before = await count();
      expect(before).toBeGreaterThan(1);
      await withTenantTx(w.tenant.id, (tx) => tx.update(documentChanges).set({ at: new Date(Date.now() - 92 * 86_400_000) }).where(eq(documentChanges.type, 'created')));
      expect(await pruneDocumentChanges()).toBe(2);
      expect(await count()).toBe(before - 2);
    });
  });

  test('a poll that finds nothing is not logged; one that finds something is', async () => {
    const w = await k.world();
    const s = await setup(w);
    const { cursor } = await s.drain(null);
    const logged = () => withTenantTx(w.tenant.id, async (tx) => (await tx.select().from(auditEvents).where(eq(auditEvents.type, 'mcp.tool_call'))).length);
    const before = await logged();
    await s.poll(cursor);
    await s.poll(cursor);
    expect(await logged()).toBe(before);
    await ok(k.patch(w.headers, `/api/v1/pages/${w.george}`, { title: 'George' }));
    await s.poll(cursor);
    expect(await logged()).toBe(before + 1);
  });

  test('it does not use up the search allowance', async () => {
    const w = await k.world();
    const s = await setup(w);
    const { cursor } = await s.drain(null);
    let refused = 0;
    for (let i = 0; i < 62; i++) if ((await s.call('kinote_changes', { cursor })).isError) refused++;
    expect(refused).toBeGreaterThan(0);
    expect((await s.call('kinote_browse', {})).isError).toBe(false);
  });
});
