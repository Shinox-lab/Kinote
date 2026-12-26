import { describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { getDb, partnerAccounts, rowsOf, spaces, tenants, users, withTenantTx } from '@kinote/db';
import { PartnerAccountSchema } from '@kinote/contracts';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

/** Which call of each step fails, counted from 1; 0 lets every call through. */
const failAt = vi.hoisted(() => ({ page: 0, key: 0, calls: 0, lastTenant: '' }));
vi.mock('../src/routes/pages.js', async (original) => {
  const real = await original<typeof import('../src/routes/pages.js')>();
  return {
    ...real,
    createPage: (...args: Parameters<typeof real.createPage>) => {
      failAt.lastTenant = args[0].tenantId;
      if (++failAt.calls === failAt.page) throw new Error('stopped halfway');
      return real.createPage(...args);
    },
  };
});
vi.mock('../src/routes/agents.js', async (original) => {
  const real = await original<typeof import('../src/routes/agents.js')>();
  return {
    ...real,
    issueAgentToken: (...args: Parameters<typeof real.issueAgentToken>) => {
      failAt.lastTenant = args[0].tenantId;
      if (failAt.key) throw new Error('stopped halfway');
      return real.issueAgentToken(...args);
    },
  };
});

describe('an account that fails halfway', () => {
  useTestDb();

  test.each([
    ['the first folder', { page: 1, key: 0 }],
    ['a middle folder', { page: 4, key: 0 }],
    ['the last folder', { page: 7, key: 0 }],
    ['the key', { page: 0, key: 1 }],
  ])('at %s leaves nothing; the next call gives a complete one', async (_name, at) => {
    const app = buildTestApp({ publicUrl: PUBLIC_URL });
    const api = partnerClient(app, (await makePartner('shinox')).token);
    Object.assign(failAt, at, { calls: 0 });
    const failed = await api.open();
    assert.deepEqual([failed.statusCode, failed.json().error], [500, 'internal_error']);
    assert.ok(failAt.lastTenant);
    assert.equal((await getDb().select().from(partnerAccounts)).length, 0);
    assert.equal((await withTenantTx(failAt.lastTenant, (tx) => tx.select().from(tenants))).length, 0);
    const [owner] = await getDb().select().from(users);
    assert.equal(rowsOf(await getDb().execute(sql`SELECT * FROM my_tenants(${owner!.id}::uuid)`)).length, 0);

    Object.assign(failAt, { page: 0, key: 0, calls: 0 });
    const res = await api.open(spa());
    assert.equal(res.statusCode, 201, res.body);
    const a = PartnerAccountSchema.parse(res.json());
    assert.equal(Object.keys(a.folders).length, 7);
    const all = await withTenantTx(a.account_id, (tx) => tx.select().from(spaces));
    assert.deepEqual(all.map((s) => s.reviewRequired), [false, false, false, false]);
  });
});
