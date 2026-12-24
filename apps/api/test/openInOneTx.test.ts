import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import { agents, agentTokens, documents, getDb, rowsOf, spaceGrants, spaces, withTenantTx, type DbTransaction } from '@kinote/db';
import { buildTestApp, signUp, useTestDb } from './support/testkit.js';
import { createSpace, insertTenantWithInbox, upsertSpaceGrant } from '../src/routes/foundations.js';
import { createAgent, issueAgentToken } from '../src/routes/agents.js';
import { createPage } from '../src/routes/pages.js';

describe('creating a workspace and its parts in one transaction', () => {
  useTestDb();

  const build = async (tx: DbTransaction, userId: string, slug: string) => {
    const t = await insertTenantWithInbox(tx, userId, { name: 'A', slug }, { skipFreeLimit: true });
    const actor = { tenantId: t.tenant.id, principalType: 'user', principalId: userId, tenantRole: 'owner' } as const;
    const space = await createSpace(actor, { name: 'A', slug: 'knowledge' }, tx);
    const agent = await createAgent(actor, { name: 'Bot' }, tx);
    await upsertSpaceGrant(actor, space.id, { principal_type: 'agent', principal_id: agent.id, role: 'editor' }, tx);
    await issueAgentToken(actor, agent.id, { name: 'k', scopes: ['read', 'edit'], expires_in_days: 365 }, tx);
    await createPage(actor, { space_id: space.id, title: 'Files', slug: 'files' }, tx);
    return t.tenant.id;
  };
  const counts = (tenantId: string) =>
    withTenantTx(tenantId, async (tx) => [
      (await tx.select().from(spaces).where(eq(spaces.tenantId, tenantId))).length,
      (await tx.select().from(agents)).length,
      (await tx.select().from(spaceGrants)).length,
      (await tx.select().from(agentTokens)).length,
      (await tx.select().from(documents)).length,
    ]);
  const owned = async (userId: string) => rowsOf(await getDb().execute(sql`SELECT * FROM my_tenants(${userId}::uuid)`)).length;

  test('it all stands when the transaction commits', async () => {
    const owner = await signUp(buildTestApp(), 'one-tx-ok@example.test');
    const id = await getDb().transaction((tx) => build(tx, owner.userId, 'one-tx-ok'));
    assert.deepEqual(await counts(id), [2, 1, 1, 1, 1]);
    assert.equal(await owned(owner.userId), 1);
  });

  test('it all goes when the transaction fails', async () => {
    const owner = await signUp(buildTestApp(), 'one-tx@example.test');
    let id = '';
    await assert.rejects(
      getDb().transaction(async (tx) => {
        id = await build(tx, owner.userId, 'one-tx');
        throw new Error('stop');
      }),
      /stop/
    );
    assert.deepEqual(await counts(id), [0, 0, 0, 0, 0]);
    assert.equal(await owned(owner.userId), 0);
  });
});
