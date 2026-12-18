import { describe, test, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import { agents, agentTokens, spaces, withTenantTx } from '@kinote/db';
import { useCaptureKit, type CaptureWorld } from './support/capturekit.js';
import { issueAgentToken, mcpRequest } from './support/mcpkit.js';
import { createAgent } from './support/testkit.js';

/** kinote_whoami: who the agent is, what its key can do in each space, and what holds its changes. */
describe('kinote_whoami', () => {
  const k = useCaptureKit();

  async function setup(w: CaptureWorld, opts: { alwaysReview?: boolean; scopes?: Array<'read' | 'capture' | 'edit'> } = {}) {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: 'ABC Clinic bot' });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: opts.alwaysReview ?? false }).where(eq(agents.id, agentId)));
    const issued = await issueAgentToken(w.tenant.id, agentId, { scopes: opts.scopes ?? ['read', 'edit'], name: 'Booking app' });
    const whoami = async () => {
      const res = await mcpRequest(k.app, issued.token, 'tools/call', { name: 'kinote_whoami', arguments: {} });
      expect(res.body.result.isError, JSON.stringify(res.body)).not.toBe(true);
      return { text: res.body.result.content[0].text as string, s: res.body.result.structuredContent as Record<string, any> };
    };
    return { agentId, ...issued, whoami };
  }
  const grant = (w: CaptureWorld, agentId: string, spaceId: string, role: 'viewer' | 'editor') =>
    k.post(w.headers, `/api/v1/spaces/${spaceId}/grants`, { principal_type: 'agent', principal_id: agentId, role });
  const newSpace = async (w: CaptureWorld, name: string, reviewRequired: boolean) => {
    const res = await k.post(w.headers, '/api/v1/spaces', { name, slug: name.toLowerCase() });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const id = res.json().id as string;
    if (reviewRequired) await withTenantTx(w.tenant.id, (tx) => tx.update(spaces).set({ reviewRequired: true }).where(eq(spaces.id, id)));
    return id;
  };

  test('listed with the read scope, read-only, with an outputSchema its result satisfies', async () => {
    const w = await k.world();
    const s = await setup(w, { scopes: ['read'] });
    const listed = await mcpRequest(k.app, s.token, 'tools/list');
    const tool = (listed.body.result.tools as Array<Record<string, any>>).find((t) => t.name === 'kinote_whoami');
    expect(tool).toBeDefined();
    expect(tool!.annotations).toMatchObject({ readOnlyHint: true });
    const { s: out } = await s.whoami();
    const check = new AjvJsonSchemaValidator().getValidator(tool!.outputSchema)(out);
    expect(check.valid, check.errorMessage).toBe(true);
  });

  test('a plain key: agent, workspace, owner and the key with no refresh expiry', async () => {
    const w = await k.world();
    const s = await setup(w);
    const { text, s: out } = await s.whoami();
    expect(out.agent).toEqual({ id: s.agentId, name: 'ABC Clinic bot', always_review: false });
    expect(out.workspace).toEqual({ name: w.tenant.name, slug: w.tenant.slug });
    expect(out.owner.name).toBeTruthy();
    expect(out.key).toMatchObject({ name: 'Booking app', abilities: ['read', 'edit'], refresh_expires_at: null });
    expect(out.key.prefix).toMatch(/^.{8}$/);
    expect(Date.parse(out.key.expires_at)).toBeGreaterThan(Date.now());
    expect(out.waiting_for_review).toBe(0);
    expect(text).toContain('ABC Clinic bot');
  });

  test('a sign-in key gives both expiry dates', async () => {
    const w = await k.world();
    const s = await setup(w);
    const refresh = new Date(Date.now() + 30 * 86_400_000);
    await withTenantTx(w.tenant.id, (tx) =>
      tx.update(agentTokens).set({ refreshTokenHash: 'x', refreshExpiresAt: refresh }).where(eq(agentTokens.id, s.tokenId))
    );
    const { s: out } = await s.whoami();
    expect(out.key.refresh_expires_at).toBe(refresh.toISOString());
    expect(out.key.expires_at).not.toBeNull();
  });

  test('per space: role, abilities the key has there, and what holds its changes', async () => {
    const w = await k.world();
    const s = await setup(w, { scopes: ['read', 'capture', 'edit'] });
    const strict = await newSpace(w, 'Strict', true);
    const reads = await newSpace(w, 'Reads', false);
    await grant(w, s.agentId, w.clients, 'editor');
    await grant(w, s.agentId, strict, 'editor');
    await grant(w, s.agentId, reads, 'viewer');

    let out = (await s.whoami()).s;
    const by = (name: string) => out.spaces.find((x: { name: string }) => x.name === name);
    expect(by('Clients')).toMatchObject({ id: w.clients, role: 'editor', can: ['read', 'capture', 'edit'], requires_review: false, changes_wait_for_review: false, review_cause: null });
    expect(by('Strict')).toMatchObject({ requires_review: true, changes_wait_for_review: true, review_cause: 'space' });
    expect(by('Reads')).toMatchObject({ role: 'viewer', can: ['read'] });

    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: true }).where(eq(agents.id, s.agentId)));
    out = (await s.whoami()).s;
    expect(by('Clients')).toMatchObject({ changes_wait_for_review: true, review_cause: 'agent' });
    expect(by('Strict')).toMatchObject({ review_cause: 'both' });
  });

  test("a key without edit can't edit even where the role allows", async () => {
    const w = await k.world();
    const s = await setup(w, { scopes: ['read'] });
    await grant(w, s.agentId, w.clients, 'editor');
    const { s: out } = await s.whoami();
    expect(out.spaces.find((x: { id: string }) => x.id === w.clients).can).toEqual(['read']);
  });
});
