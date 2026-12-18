import { describe, test, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { agents, captures, withTenantTx } from '@kinote/db';
import type { Agent } from '@kinote/contracts';
import { agentCapture, useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { callTool, issueAgentToken, mcpRequest } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

const short = (id: string) => id.replaceAll('-', '').slice(0, 8);

/** The Agents page's per-agent status: what waits for review, what was refused, and what holds its changes. */
describe('agent status in the agent list', () => {
  const k = useCaptureKit();

  async function setup(w: CaptureWorld, alwaysReview: boolean) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: 'Booking bot' });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview }).where(eq(agents.id, agentId)));
    await k.post(w.headers, `/api/v1/spaces/${w.clients}/grants`, { principal_type: 'agent', principal_id: agentId, role: 'editor' });
    const { token, tokenId } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'capture', 'edit'] });
    const call = (name: string, args: object) => callTool(k.app, token, name, args);
    const view = async (): Promise<Agent> => {
      const res = await k.get(w.headers, '/api/v1/agents');
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as Agent[]).find((a) => a.id === agentId)!;
    };
    return { agentId, token, tokenId, call, view };
  }

  test('waiting counts its held versions, its captures\' held versions and its open suggestions, not routing questions', async () => {
    const w = await k.world();
    const s = await setup(w, true);
    for (const title of ['Opening hours', 'Prices']) {
      const res = await s.call('kinote_create', { title, under: 'Clients', markdown: `${title} text.` });
      expect(res.isError, res.text).toBe(false);
    }
    const del = await s.call('kinote_delete', { page_id: short(w.sep29), reason: 'Topic removed' });
    expect(del.isError, del.text).toBe(false);
    await agentCapture(w.tenant.id, s.agentId, 'George launch moved to December.');
    await w.run();
    await withTenantTx(w.tenant.id, (tx) =>
      tx.insert(captures).values({ tenantId: w.tenant.id, senderType: 'agent', senderId: s.agentId, channel: 'mcp', text: 'Which Acme?', status: 'waiting_for_answer' })
    );

    const a = await s.view();
    expect(a.waiting).toEqual({ versions: 2, suggestions: 1, captures: 1, total: 4 });
  });

  test('nothing waiting is all zeros', async () => {
    const w = await k.world();
    const s = await setup(w, false);
    expect((await s.view()).waiting).toEqual({ versions: 0, suggestions: 0, captures: 0, total: 0 });
  });

  test('refusals merge refused tool calls with refused sign-ins', async () => {
    const w = await k.world();
    const s = await setup(w, false);
    const bad = await s.call('kinote_read', { page_id: 'deadbeef' });
    expect(bad.isError).toBe(true);
    const expired = await issueAgentToken(w.tenant.id, s.agentId, { expiresAt: new Date(Date.now() - 1000) });
    expect((await mcpRequest(k.app, expired.token, 'tools/list')).status).toBe(401);
    expect((await mcpRequest(k.app, expired.token, 'tools/list')).status).toBe(401);

    const a = await s.view();
    expect(a.refusals.last24h).toBe(3);
    expect(a.refusals.recent[0]).toMatchObject({ source: 'sign_in', tool: null, reason: 'key expired' });
    const tool = a.refusals.recent.find((r) => r.source === 'tool')!;
    expect(tool.tool).toBe('kinote_read');
    expect(tool.reason.length).toBeGreaterThan(0);
    expect(tool.reason.length).toBeLessThanOrEqual(120);
    expect(tool.reason).not.toContain('\n');
    const tok = a.tokens.find((t) => t.id === expired.tokenId)!;
    expect(tok.lastRefusedReason).toBe('expired');
    expect(tok.lastRefusedAt).not.toBeNull();
  });

  test('review per granted space gives the result for each combination', async () => {
    const w = await k.world();
    const strict = (await k.post(w.headers, '/api/v1/spaces', { name: 'Strict', slug: 'strict', review_required: true })).json().id as string;
    const s = await setup(w, false);
    await k.post(w.headers, `/api/v1/spaces/${strict}/grants`, { principal_type: 'agent', principal_id: s.agentId, role: 'viewer' });
    let a = await s.view();
    expect(a.review).toEqual(
      expect.arrayContaining([
        { spaceId: w.clients, spaceName: 'Clients', spaceRequiresReview: false, changesWait: false },
        { spaceId: strict, spaceName: 'Strict', spaceRequiresReview: true, changesWait: true },
      ])
    );
    expect(a.review).toHaveLength(2);
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: true }).where(eq(agents.id, s.agentId)));
    a = await s.view();
    expect(a.review.every((r) => r.changesWait)).toBe(true);
  });

  test('an agent made on the Agents page starts with Always review off', async () => {
    const w = await k.world();
    const res = await k.post(w.headers, '/api/v1/agents', { name: 'Fresh' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().alwaysReview).toBe(false);
  });
});
