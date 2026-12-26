import { describe, expect, test } from 'vitest';
import { and, desc, eq } from 'drizzle-orm';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { agents, auditEvents, spaces, versions, withTenantTx } from '@kinote/db';
import type { BlockLike } from '@kinote/shared';
import { readBlocks } from '../../collab/test/support/blocks.js';
import { storedDoc } from '../../collab/test/support/collabWorld.js';
import { useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { issueAgentToken, mcpRequest } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

const short = (id: string) => id.replaceAll('-', '').slice(0, 8);
const TEXT = 'George is a client. Launch is in November.';

/** kinote_read level "markdown" and kinote_replace_page: a program that keeps its own copy of a page. */
describe('exact read and whole-page replace', () => {
  const k = useCaptureKit();
  const validator = new AjvJsonSchemaValidator();

  async function setup(w: CaptureWorld, opts: { role?: 'editor' | 'viewer'; alwaysReview?: boolean } = {}) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: 'Sync bot' });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: opts.alwaysReview ?? false }).where(eq(agents.id, agentId)));
    await k.post(w.headers, `/api/v1/spaces/${w.clients}/grants`, { principal_type: 'agent', principal_id: agentId, role: opts.role ?? 'editor' });
    const { token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'edit'] });
    const listed = (await mcpRequest(k.app, token, 'tools/list')).body.result.tools as Array<{ name: string; outputSchema: object }>;
    /** Structured content is checked against the listed schema on errors too: a client built on the SDK does. */
    const call = async (name: string, args: object) => {
      const { result } = (await mcpRequest(k.app, token, 'tools/call', { name, arguments: args })).body;
      const structured = result.structuredContent as Record<string, any> | undefined;
      if (structured) {
        const check = validator.getValidator(listed.find((t) => t.name === name)!.outputSchema as never)(structured);
        expect(check.valid, `${name}: ${check.errorMessage}`).toBe(true);
      }
      return { text: result.content[0].text as string, isError: result.isError === true, structured };
    };
    const read = async (pageId = w.george) => (await call('kinote_read', { page_id: pageId, level: 'markdown' })).structured!;
    const replace = (args: object) => call('kinote_replace_page', { page_id: w.george, base_version: 1, ...args });
    /** A person's edit: in the live page, not yet a version. */
    const type = (block: object, after: string | null = null) =>
      k.collab.applyBlockOps({ tenantId: w.tenant.id, pageId: w.george, actor: { type: 'user', id: w.owner.userId }, source: 'human', ops: [{ op: 'insert_after', after, blocks: [block as never] }] });
    return { agentId, call, read, replace, type };
  }
  const paragraph = (text: string, styles: object = {}) => ({ id: crypto.randomUUID(), type: 'paragraph', props: {}, content: [{ type: 'text', text, styles }], children: [] });
  const blocksOf = async (w: CaptureWorld, id = w.george) => readBlocks(await storedDoc(w.tenant.id, id)) as BlockLike[];
  const versionsOf = (w: CaptureWorld, id = w.george) =>
    withTenantTx(w.tenant.id, (tx) => tx.select().from(versions).where(eq(versions.documentId, id)).orderBy(desc(versions.number)));

  describe('kinote_read level "markdown"', () => {
    test('gives the last saved version, whole, with where the page is', async () => {
      const w = await k.world();
      const s = await setup(w);
      expect(await s.read()).toEqual({
        page_id: w.george, kind: 'page', title: 'Client - George', space_id: w.clients, parent_id: null, version: 1, state: 'searchable', indexed_version: 1,
        markdown: TEXT, formatting_lost: false, unsaved_changes: false,
      });
      const long = Array.from({ length: 900 }, (_, i) => `${i + 1}. Item ${i} ${'word '.repeat(20).trim()}`).join('\n');
      const made = await s.call('kinote_create', { title: 'Long', under: short(w.george), markdown: long });
      const whole = await s.call('kinote_read', { page_id: made.structured!.page_id, level: 'markdown' });
      expect(whole.structured!.markdown.split('\n\n')).toHaveLength(900);
      expect(whole.structured!.markdown).toMatch(/900\. Item 899 (word ?)+$/);
      expect(whole.structured!.parent_id).toBe(w.george);
      expect(whole.text).not.toContain('Item 899');
    });

    test('text being typed is announced, not returned and not saved by the read', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.type(paragraph('Half a sent', { underline: true }));
      expect(await s.read()).toMatchObject({ version: 1, markdown: TEXT, unsaved_changes: true });
      expect(await versionsOf(w)).toHaveLength(1);
    });

    test('says when formatting is not in the Markdown', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.type(paragraph('Underlined', { underline: true }));
      await k.post(w.headers, `/api/v1/pages/${w.george}/snapshot`);
      expect(await s.read()).toMatchObject({ version: 2, markdown: `Underlined\n\n${TEXT}`, formatting_lost: true });
    });

    test('a page without a version has version null and its live text; a file has no such level', async () => {
      const w = await k.world();
      const s = await setup(w);
      const made = await k.post(w.headers, '/api/v1/pages', { space_id: w.clients, title: 'Draft', slug: 'draft', markdown: 'Not saved yet.' });
      expect(await s.read(made.json().id)).toMatchObject({ version: null, state: 'draft', markdown: 'Not saved yet.', unsaved_changes: true });
      const file = await k.upload(w.headers, w.clients, 'prices.csv', 'a,b\n1,2\n');
      const res = await s.call('kinote_read', { page_id: file, level: 'markdown' });
      expect(res).toMatchObject({ isError: true, text: 'Level "markdown" is for pages. kinote_download gets a file.' });
    });

    test('has its own allowance of 60 a minute, apart from search', async () => {
      const w = await k.world();
      const s = await setup(w);
      for (let i = 0; i < 60; i++) expect((await s.call('kinote_read', { page_id: 'ffffffff', level: 'markdown' })).text).toContain('No page');
      expect((await s.call('kinote_read', { page_id: w.george, level: 'markdown' })).text).toMatch(/^Too many kinote_read calls\. Try again in \d+ seconds\.$/);
      expect((await s.call('kinote_read', { page_id: w.george })).isError).toBe(false);
    });
  });

  describe('kinote_replace_page', () => {
    test('writes the new text as the agent, over a block a person just edited, and keeps the rest', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.type(paragraph('Underlined', { underline: true }));
      const george = (await blocksOf(w))[1]!;
      await k.collab.applyBlockOps({ tenantId: w.tenant.id, pageId: w.george, actor: { type: 'user', id: w.owner.userId }, source: 'human', ops: [{ op: 'replace', blockId: george.id, blocks: [{ ...george, content: [{ type: 'text', text: 'Edited just now.', styles: {} }] } as never] }] });
      await k.post(w.headers, `/api/v1/pages/${w.george}/snapshot`);
      const before = await blocksOf(w);

      const res = await s.replace({ base_version: 2, markdown: 'Underlined\n\nEdited by the owner.\n\n- one\n- two' });
      expect(res.isError, res.text).toBe(false);
      const markdown = 'Underlined\n\nEdited by the owner.\n\n* one\n\n* two';
      expect(res.structured).toEqual({ page_id: w.george, result: 'replaced', title: 'Client - George', version: 3, state: 'indexing', markdown, review_id: null, review_url: null });
      const after = await blocksOf(w);
      expect(after[0]).toEqual(before[0]);
      expect(after[1]!.id).toBe(before[1]!.id);
      expect(after).toHaveLength(4);
      const [latest] = await versionsOf(w);
      expect(latest).toMatchObject({ number: 3, createdByType: 'agent', createdBy: s.agentId, reason: 'agent' });
      await w.run();
      expect(await s.read()).toMatchObject({ version: 3, state: 'searchable', markdown });
    });

    test('an old base_version is a conflict: nothing is written and the current text comes back', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.replace({ markdown: 'Second.', title: 'Second title' });
      const res = await s.replace({ base_version: 1, markdown: 'Third.' });
      expect(res.isError).toBe(true);
      expect(res.structured).toEqual({ page_id: w.george, error: 'version_conflict', current: { version: 2, title: 'Second title', markdown: 'Second.' } });
      expect(res.text).toContain('Nothing was written');
      expect(await versionsOf(w)).toHaveLength(2);
      expect(await k.pageText(w.tenant.id, w.george)).toBe('Second.');
    });

    test("a person's typing that is not a version yet counts as a change, and is saved as theirs", async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.type(paragraph('Typed by the owner.'));
      const res = await s.replace({ markdown: 'Overwrite.' });
      expect(res.structured).toMatchObject({ error: 'version_conflict', current: { version: 2, markdown: `Typed by the owner.\n\n${TEXT}` } });
      const [latest] = await versionsOf(w);
      expect(latest).toMatchObject({ number: 2, createdByType: 'user', createdBy: w.owner.userId, reason: 'quiet' });
      expect(await k.pageText(w.tenant.id, w.george)).toContain('Typed by the owner.');
    });

    test('typing that lands between the check and the write is a conflict too', async () => {
      const w = await k.world();
      const s = await setup(w);
      const real = k.collab.replacePage.bind(k.collab);
      let calls = 0;
      k.collab.replacePage = async (a) => {
        if (calls++ === 0) await s.type(paragraph('Typed in between.'));
        return real(a);
      };
      try {
        const res = await s.replace({ markdown: 'Overwrite.' });
        expect(res.structured).toMatchObject({ error: 'version_conflict', current: { version: 2, markdown: `Typed in between.\n\n${TEXT}` } });
        expect(calls).toBe(1);
      } finally {
        k.collab.replacePage = real;
      }
      expect(await k.pageText(w.tenant.id, w.george)).toBe(`Typed in between.\n${TEXT}`);
    });

    test('sending the same text again is unchanged, whatever its base, and makes no version', async () => {
      const w = await k.world();
      const s = await setup(w);
      const sent = { base_version: 1, title: 'George', markdown: '- a\n- b' };
      expect((await s.replace(sent)).structured).toMatchObject({ result: 'replaced', version: 2 });
      const again = await s.replace(sent);
      expect(again.isError, again.text).toBe(false);
      expect(again.structured).toMatchObject({ result: 'unchanged', version: 2, title: 'George', markdown: '* a\n\n* b' });
      expect(await versionsOf(w)).toHaveLength(2);
    });

    test('a title alone changes the title, and is recorded as a rename', async () => {
      const w = await k.world();
      const s = await setup(w);
      expect((await s.replace({ title: '  George Tan ', markdown: TEXT })).structured).toMatchObject({ result: 'replaced', version: 2, title: 'George Tan', markdown: TEXT });
      const [renamed] = await withTenantTx(w.tenant.id, (tx) => tx.select().from(auditEvents).where(and(eq(auditEvents.type, 'page.renamed'), eq(auditEvents.subjectId, w.george))));
      expect(renamed).toMatchObject({ actorType: 'agent', actorId: s.agentId, payload: { previousTitle: 'Client - George', title: 'George Tan' } });
    });

    test('waits for review where changes do', async () => {
      const w = await k.world();
      const s = await setup(w);
      await withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: true }).where(eq(spaces.id, w.clients)));
      const res = await s.replace({ markdown: 'New.' });
      expect(res.structured).toMatchObject({ version: 2, state: 'waiting_for_review' });
      expect(res.text).toContain(`waiting for review (review ${short(res.structured!.review_id)})`);
      await withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: false }).where(eq(spaces.id, w.clients)));
      const strict = await setup(w, { alwaysReview: true });
      expect((await strict.replace({ base_version: 2, markdown: 'Newer.' })).structured).toMatchObject({ version: 3, state: 'waiting_for_review' });
    });

    test('a page that has no version yet takes base_version null', async () => {
      const w = await k.world();
      const s = await setup(w);
      const made = (await s.call('kinote_create', { title: 'Empty', under: 'Clients' })).structured!;
      expect(made.version).toBeNull();
      const res = await s.replace({ page_id: made.page_id, base_version: null, markdown: 'First words.' });
      expect(res.structured).toMatchObject({ result: 'replaced', version: 1, markdown: 'First words.' });
    });

    test('refusals: no edit access, a file, no text, a deleted page', async () => {
      const w = await k.world();
      const viewer = await setup(w, { role: 'viewer' });
      expect((await viewer.replace({ markdown: 'x' })).text).toBe('no edit access: a person can change this page');
      const s = await setup(w);
      const file = await k.upload(w.headers, w.clients, 'prices.csv', 'a,b\n1,2\n');
      expect((await s.replace({ page_id: file, markdown: 'x' })).text).toBe('kinote_replace_page changes pages. For a file use kinote_replace.');
      expect((await s.replace({ markdown: ' \n' })).text).toBe('The Markdown has no text. To remove the page use kinote_delete.');
      await s.call('kinote_delete', { page_id: w.sep29, reason: 'Old' });
      expect((await s.replace({ page_id: w.sep29, markdown: 'x' })).text).toBe('The page is deleted. Restore it first with kinote_restore.');
      expect(await k.pageText(w.tenant.id, w.george)).toBe(TEXT);
    });

    test('a page of a million characters is replaced whole', async () => {
      const w = await k.world();
      const s = await setup(w);
      const markdown = Array.from({ length: 4800 }, (_, i) => `Paragraph ${i} ${'word '.repeat(38).trim()}`).join('\n\n');
      expect(markdown.length).toBeGreaterThan(950_000);
      const started = Date.now();
      expect((await s.replace({ markdown })).structured).toMatchObject({ version: 2, markdown });
      const edited = `${markdown}\n\nThe end.`;
      expect((await s.replace({ base_version: 2, markdown: edited })).structured!.markdown).toBe(edited);
      console.log(`two million-character replaces: ${Date.now() - started} ms`);
    }, 60_000);

    test('undoing the agent brings the earlier text back', async () => {
      const w = await k.world();
      const s = await setup(w);
      await s.replace({ markdown: 'Wrong.' });
      const [v1] = (await versionsOf(w)).slice(-1);
      const res = await k.post(w.headers, `/api/v1/pages/${w.george}/versions/${v1!.number}/restore`);
      expect(res.statusCode, res.body).toBeLessThan(300);
      expect(await k.pageText(w.tenant.id, w.george)).toBe(TEXT);
    });
  });
});
