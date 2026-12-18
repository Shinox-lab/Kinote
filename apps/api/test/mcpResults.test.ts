import { describe, test, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { agents, spaces, withTenantTx } from '@kinote/db';
import { pageState, reviewMarker, reviewRef } from '../src/mcp/results.js';
import { useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { issueAgentToken, mcpRequest } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

const short = (id: string) => id.replaceAll('-', '').slice(0, 8);
const MARKER = 'waiting for review (review ';

describe('pageState', () => {
  test('maps version statuses to what an agent acts on', () => {
    expect(pageState('pending_review')).toBe('waiting_for_review');
    expect(pageState('extracting')).toBe('indexing');
    expect(pageState('indexing')).toBe('indexing');
    expect(pageState('indexed')).toBe('searchable');
    for (const s of ['rejected', 'withdrawn', 'failed', 'stored'] as const) expect(pageState(s)).toBe(s);
    expect(pageState(null)).toBe('draft');
  });
  test('reviewRef points at the Reviews page, or is null with nothing held', () => {
    const ctx = { agent: { tenantSlug: 'abc-clinic' }, deps: { publicUrl: 'https://kinote.example/' } } as never;
    expect(reviewRef(ctx, 'v1')).toEqual({ review_id: 'v1', review_url: 'https://kinote.example/w/abc-clinic/reviews?review=v1' });
    expect(reviewRef(ctx, null)).toEqual({ review_id: null, review_url: null });
  });
  test('the marker names the first 8 characters of the review id', () => {
    expect(reviewMarker('1a2b3c4d-0000-4000-8000-000000000000')).toBe('waiting for review (review 1a2b3c4d)');
  });
});

/** Page tools return fields alongside their text, and declare the shape in tools/list. */
describe('structured results on the page tools', () => {
  const k = useCaptureKit();
  const validator = new AjvJsonSchemaValidator();

  async function setup(w: CaptureWorld, opts: { alwaysReview?: boolean } = {}) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: 'Booking bot' });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: opts.alwaysReview ?? false }).where(eq(agents.id, agentId)));
    await k.post(w.headers, `/api/v1/spaces/${w.clients}/grants`, { principal_type: 'agent', principal_id: agentId, role: 'editor' });
    const { token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'capture', 'edit'] });
    const listed = await mcpRequest(k.app, token, 'tools/list');
    const schemas = new Map((listed.body.result.tools as Array<{ name: string; outputSchema?: object }>).map((t) => [t.name, t.outputSchema]));
    /** Calls a tool; a non-error result must carry structuredContent that validates against the listed outputSchema. */
    const call = async (name: string, args: object) => {
      const res = await mcpRequest(k.app, token, 'tools/call', { name, arguments: args });
      const r = res.body.result;
      const text = (r.content as Array<{ type: string; text?: string }>).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      const out = { text, isError: r.isError === true, structured: r.structuredContent as Record<string, any> | undefined };
      if (out.isError) {
        expect(out.structured).toBeUndefined();
        return out;
      }
      const schema = schemas.get(name);
      expect(schema, `${name} lists an outputSchema`).toBeDefined();
      expect(out.structured, `${name} returns structuredContent`).toBeDefined();
      const check = validator.getValidator(schema as never)(out.structured);
      expect(check.valid, `${name}: ${check.errorMessage}`).toBe(true);
      // The marker appears exactly when something is held.
      const held = typeof out.structured!.review_id === 'string';
      expect(out.text.includes(MARKER), `${name} marker: ${out.text}`).toBe(held);
      if (held) expect(out.text).toContain(`${MARKER}${short(out.structured!.review_id)})`);
      return out;
    };
    return { agentId, call };
  }
  const requireReview = (w: CaptureWorld) =>
    withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: true }).where(eq(spaces.id, w.clients)));
  const createdId = (text: string) => /\(([0-9a-f]{8})\)/.exec(text)![1]!;

  test('kinote_create: fields, and the review id when held', async () => {
    const w = await k.world();
    const s = await setup(w);
    const open = await s.call('kinote_create', { title: 'Opening hours', under: short(w.george), markdown: 'Nine to five.' });
    expect(open.structured).toMatchObject({ title: 'Opening hours', space_id: w.clients, parent_id: w.george, version: 1, state: 'indexing', review_id: null, review_url: null });
    expect(short(open.structured!.page_id)).toBe(createdId(open.text));

    await requireReview(w);
    const held = await s.call('kinote_create', { title: 'Prices', under: 'Clients', markdown: 'Ten dollars.' });
    expect(held.structured).toMatchObject({ parent_id: null, state: 'waiting_for_review' });
    expect(held.structured!.review_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(held.structured!.review_url).toBeNull(); // this test server has no PUBLIC_URL
  });

  test('kinote_edit: per-edit results, suggestion ids, and the held version', async () => {
    const w = await k.world();
    const s = await setup(w, { alwaysReview: true });
    const blocks = await s.call('kinote_read', { page_id: short(w.george), level: 'full' });
    const blockId = /\[([0-9a-f]{8})\]/.exec(blocks.text)![1]!;
    const out = await s.call('kinote_edit', {
      page_id: short(w.george),
      edits: [{ after_block_id: null, markdown: 'Top line.' }, { remove_block_id: blockId }],
    });
    expect(out.structured).toMatchObject({ page_id: w.george, state: 'waiting_for_review' });
    expect(out.structured!.edits).toEqual([
      expect.objectContaining({ label: 'top', result: 'applied', suggestion_id: null }),
      expect.objectContaining({ label: blockId, result: 'suggested', suggestion_id: expect.stringMatching(/^[0-9a-f-]{36}$/) }),
    ]);
  });

  test('kinote_edit where every edit is refused: isError text, no structured part', async () => {
    const w = await k.world();
    const s = await setup(w);
    const out = await s.call('kinote_edit', { page_id: short(w.george), edits: [{ block_id: 'deadbeef', old: 'x', new: 'y' }] });
    expect(out.isError).toBe(true);
  });

  test('kinote_delete: deleted, or requested with the suggestion as the review id', async () => {
    const w = await k.world();
    const s = await setup(w);
    const done = await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Old' });
    expect(done.structured).toEqual({ page_id: w.sep29, result: 'deleted', review_id: null, review_url: null });

    await requireReview(w);
    const made = await s.call('kinote_create', { title: 'Temp', under: 'Clients', markdown: 'x' });
    const asked = await s.call('kinote_delete', { page_id: short(made.structured!.page_id), reason: 'Not needed' });
    expect(asked.structured).toMatchObject({ result: 'requested' });
    expect(asked.text).toContain('Asked to delete "Temp"');
  });

  test('kinote_move and kinote_restore: place and state; restore comes back withdrawn', async () => {
    const w = await k.world();
    const s = await setup(w);
    const moved = await s.call('kinote_move', { page_id: short(w.sep29), under: 'Clients' });
    expect(moved.structured).toMatchObject({ page_id: w.sep29, space_id: w.clients, parent_id: null, review_id: null, review_url: null });
    await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Old' });
    const back = await s.call('kinote_restore', { page_id: short(w.sep29) });
    expect(back.structured).toMatchObject({ page_id: w.sep29, space_id: w.clients, parent_id: null, state: 'withdrawn', review_id: null, review_url: null });
    expect(back.text).toContain('It waits for review before it is searchable again.');
  });

  test('kinote_read: the page object at every level and on every part', async () => {
    const w = await k.world();
    const s = await setup(w);
    await w.run();
    for (const level of ['outline', 'full', 'info', 'versions']) {
      const out = await s.call('kinote_read', { page_id: short(w.george), level });
      expect(out.structured, level).toEqual({ page_id: w.george, kind: 'page', title: 'Client - George', space_id: w.clients, version: 1, state: 'searchable', indexed_version: 1 });
    }
    const long = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${'words '.repeat(30)}`).join('\n\n');
    const big = await s.call('kinote_create', { title: 'Long', under: 'Clients', markdown: long });
    const first = await s.call('kinote_read', { page_id: short(big.structured!.page_id), level: 'full' });
    const cursor = /cursor "([^"]+)"/.exec(first.text)![1]!;
    const second = await s.call('kinote_read', { page_id: short(big.structured!.page_id), level: 'full', cursor });
    expect(second.structured).toEqual(first.structured);
    expect(first.structured).toMatchObject({ title: 'Long', indexed_version: null });
  });

  test('kinote_replace: the review marker and id when the new version is held', async () => {
    const w = await k.world();
    const s = await setup(w);
    await requireReview(w);
    const fileId = await k.upload(w.headers, w.clients, 'prices.csv', 'a,b\n1,2\n');
    await w.run();
    const out = await s.call('kinote_replace', { page_id: fileId, base_version: 1, content_text: 'a,b\n1,3\n' });
    expect(out.structured).toMatchObject({ page_id: fileId, version: 2, state: 'waiting_for_review' });
    expect(out.text).toContain('waiting for review in Clients');
  });
});
