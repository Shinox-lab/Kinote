import { describe, test, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { agents, withTenantTx } from '@kinote/db';
import type { Agent } from '@kinote/contracts';
import { agentCapture, useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { callTool, issueAgentToken } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

const short = (id: string) => id.replaceAll('-', '').slice(0, 8);

/** The Reviews page's standalone requests (suggestions on pages with nothing held) and its agent filter. */
describe('review requests and the agent filter', () => {
  const k = useCaptureKit();

  async function bot(w: CaptureWorld, name: string) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: true }).where(eq(agents.id, agentId)));
    await k.post(w.headers, `/api/v1/spaces/${w.clients}/grants`, { principal_type: 'agent', principal_id: agentId, role: 'editor' });
    const { token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'capture', 'edit'] });
    return { agentId, call: (tool: string, args: object) => callTool(k.app, token, tool, args) };
  }

  test('a delete request on a page with nothing held is listed on its own', async () => {
    const w = await k.world();
    const b = await bot(w, 'Booking bot');
    expect((await b.call('kinote_delete', { page_id: short(w.sep29), reason: 'Topic removed' })).isError).toBe(false);
    const res = await k.get(w.headers, '/api/v1/reviews/requests');
    expect(res.statusCode, res.body).toBe(200);
    const items = res.json();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ suggestion: { kind: 'archive', reason: 'Topic removed' }, document: { id: w.sep29, title: '29Sep', spaceName: 'Clients' }, canDecide: true });
    expect(items[0].suggestion.proposedBy).toMatchObject({ name: 'Booking bot' });
  });

  test('a suggestion on a page with a held version stays inside that item', async () => {
    const w = await k.world();
    const b = await bot(w, 'Booking bot');
    const made = await b.call('kinote_create', { title: 'Opening hours', under: 'Clients', markdown: 'Nine to five.' });
    const id = /\(([0-9a-f]{8})\)/.exec(made.text)![1]!;
    const del = await b.call('kinote_delete', { page_id: id, reason: 'Changed my mind' });
    expect(del.isError, del.text).toBe(false);
    expect((await k.get(w.headers, '/api/v1/reviews/requests')).json()).toHaveLength(0);
    const queue = (await k.get(w.headers, '/api/v1/reviews')).json() as Array<{ document: { title: string }; suggestions: Array<{ kind: string }> }>;
    expect(queue.find((i) => i.document.title === 'Opening hours')!.suggestions.map((s) => s.kind)).toEqual(['archive']);
  });

  test("the agent filter keeps one agent's items, and they add up to its waiting count", async () => {
    const w = await k.world();
    const a = await bot(w, 'Booking bot');
    const other = await bot(w, 'Other bot');
    expect((await a.call('kinote_create', { title: 'Opening hours', under: 'Clients', markdown: 'Nine to five.' })).isError).toBe(false);
    expect((await a.call('kinote_delete', { page_id: short(w.sep29), reason: 'Topic removed' })).isError).toBe(false);
    await agentCapture(w.tenant.id, a.agentId, 'George launch moved to December.');
    await w.run();
    expect((await other.call('kinote_create', { title: 'Parking', under: 'Clients', markdown: 'Behind the shop.' })).isError).toBe(false);

    const queue = (await k.get(w.headers, `/api/v1/reviews?agent=${a.agentId}`)).json() as Array<{ document: { title: string } }>;
    const requests = (await k.get(w.headers, `/api/v1/reviews/requests?agent=${a.agentId}`)).json() as unknown[];
    expect(queue.map((i) => i.document.title).sort()).toEqual(['Client - George', 'Opening hours']);
    expect(requests).toHaveLength(1);
    const agentsList = (await k.get(w.headers, '/api/v1/agents')).json() as Agent[];
    expect(queue.length + requests.length).toBe(agentsList.find((x) => x.id === a.agentId)!.waiting.total);

    const theirs = (await k.get(w.headers, `/api/v1/reviews?agent=${other.agentId}`)).json() as Array<{ document: { title: string } }>;
    expect(theirs.map((i) => i.document.title)).toEqual(['Parking']);
    expect((await k.get(w.headers, '/api/v1/reviews')).json()).toHaveLength(3);
  });

  test('an unknown agent filter is an empty list', async () => {
    const w = await k.world();
    const res = await k.get(w.headers, '/api/v1/reviews?agent=00000000-0000-4000-8000-000000000000');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });
});
