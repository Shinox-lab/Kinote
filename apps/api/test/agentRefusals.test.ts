import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { agentTokens, agents, auditEvents, memberships, withTenantTx } from '@kinote/db';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { agentWorld, issueAgentToken } from './support/mcpkit.js';
import { bearer } from './support/sourcekit.js';
import { recordRefusal } from '../src/auth/refusals.js';

describe('refused keys are recorded on the key', () => {
  let app: ReturnType<typeof buildTestApp>;
  useTestDb();
  beforeEach(() => {
    app = buildTestApp();
    app.get('/test/agent-whoami', { config: { auth: 'agent' } }, async () => ({ ok: true }));
  });
  const call = (token: string) => app.inject({ method: 'GET', url: '/test/agent-whoami', headers: bearer(token) });
  const tokenRow = async (tenantId: string, id: string) =>
    (await withTenantTx(tenantId, (tx) => tx.select().from(agentTokens).where(eq(agentTokens.id, id))))[0]!;

  test('each refusal kind is a 401 that records its reason', async () => {
    const w = await agentWorld(app, 'refuse-kinds');
    const expired = await issueAgentToken(w.tenant.id, w.agentId, { expiresAt: new Date(Date.now() - 1000) });
    const revoked = await issueAgentToken(w.tenant.id, w.agentId);
    await withTenantTx(w.tenant.id, (tx) => tx.update(agentTokens).set({ revokedAt: new Date() }).where(eq(agentTokens.id, revoked.tokenId)));
    for (const [t, reason] of [
      [expired, 'expired'],
      [revoked, 'revoked'],
    ] as const) {
      const res = await call(t.token);
      assert.equal(res.statusCode, 401);
      const row = await tokenRow(w.tenant.id, t.tokenId);
      assert.equal(row.lastRefusedReason, reason);
      assert.ok(row.lastRefusedAt);
      assert.equal(row.refusedCount, 1);
    }

    const disabled = await agentWorld(app, 'refuse-disabled');
    await withTenantTx(disabled.tenant.id, (tx) => tx.update(agents).set({ disabledAt: new Date() }).where(eq(agents.id, disabled.agentId)));
    assert.equal((await call(disabled.token)).statusCode, 401);
    assert.equal((await tokenRow(disabled.tenant.id, disabled.tokenId)).lastRefusedReason, 'agent_disabled');

    const leaver = await agentWorld(app, 'refuse-leaver');
    await withTenantTx(leaver.tenant.id, (tx) =>
      tx.delete(memberships).where(and(eq(memberships.tenantId, leaver.tenant.id), eq(memberships.userId, leaver.owner.userId)))
    );
    assert.equal((await call(leaver.token)).statusCode, 401);
    assert.equal((await tokenRow(leaver.tenant.id, leaver.tokenId)).lastRefusedReason, 'owner_left');
  });

  test('the count adds up within a UTC day and restarts the next day, with no audit rows', async () => {
    const w = await agentWorld(app, 'refuse-count');
    const expired = await issueAgentToken(w.tenant.id, w.agentId, { expiresAt: new Date(Date.now() - 1000) });
    await call(expired.token);
    await call(expired.token);
    assert.equal((await tokenRow(w.tenant.id, expired.tokenId)).refusedCount, 2);
    await withTenantTx(w.tenant.id, (tx) => tx.update(agentTokens).set({ refusedDay: '2000-01-01' }).where(eq(agentTokens.id, expired.tokenId)));
    await call(expired.token);
    const row = await tokenRow(w.tenant.id, expired.tokenId);
    assert.equal(row.refusedCount, 1);
    assert.equal(row.refusedDay, new Date().toISOString().slice(0, 10));
    const audits = await withTenantTx(w.tenant.id, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.subjectId, w.agentId)));
    assert.equal(audits.filter((a) => a.type.includes('refus')).length, 0);
  });

  test("a sign-in key's expired access token is routine until its refresh token expires too", async () => {
    const w = await agentWorld(app, 'refuse-signin');
    const t = await issueAgentToken(w.tenant.id, w.agentId, { expiresAt: new Date(Date.now() - 1000) });
    await withTenantTx(w.tenant.id, (tx) =>
      tx
        .update(agentTokens)
        .set({ refreshTokenHash: 'x'.repeat(64), refreshExpiresAt: new Date(Date.now() + 86_400_000) })
        .where(eq(agentTokens.id, t.tokenId))
    );
    assert.equal((await call(t.token)).statusCode, 401);
    let row = await tokenRow(w.tenant.id, t.tokenId);
    assert.equal(row.lastRefusedAt, null);
    assert.equal(row.refusedCount, 0);

    await withTenantTx(w.tenant.id, (tx) => tx.update(agentTokens).set({ refreshExpiresAt: new Date(Date.now() - 1000) }).where(eq(agentTokens.id, t.tokenId)));
    assert.equal((await call(t.token)).statusCode, 401);
    row = await tokenRow(w.tenant.id, t.tokenId);
    assert.equal(row.lastRefusedReason, 'expired');
  });

  test('a write that fails is swallowed', async () => {
    await assert.doesNotReject(recordRefusal('not-a-uuid', 'also-not', 'expired', new Date()));
  });
});
