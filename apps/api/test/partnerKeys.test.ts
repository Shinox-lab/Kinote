import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { agentTokens, withTenantTx } from '@kinote/db';
import type { PartnerAccount } from '@kinote/contracts';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { mcpRequest } from './support/mcpkit.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

describe('keys of a partner account', () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  let a: PartnerAccount;
  useTestDb();
  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL });
    api = partnerClient(app, (await makePartner('shinox')).token);
    a = (await api.open()).json();
  });
  const status = async (secret: string) => (await mcpRequest(app, secret, 'tools/list')).status;

  test('two keys work together; the revoked one fails at once', async () => {
    const res = await api.newKey(a.external_id);
    assert.equal(res.statusCode, 201, res.body);
    const b: PartnerAccount = res.json();
    assert.equal(b.keys.length, 2);
    assert.ok(!res.body.includes(a.key!.secret));
    assert.deepEqual([await status(a.key!.secret), await status(b.key!.secret)], [200, 200]);
    const [row] = await withTenantTx(a.account_id, (tx) => tx.select().from(agentTokens).where(eq(agentTokens.id, b.key!.id)));
    assert.deepEqual(row!.scopes, ['read', 'edit']);
    assert.ok(Math.abs(Date.parse(b.key!.expires_at) - Date.now() - 365 * 86_400_000) < 60_000);

    const revoked = await api.revoke(a.external_id, a.key!.id);
    assert.equal(revoked.statusCode, 200);
    assert.equal(revoked.json().key, null);
    const at = revoked.json().keys.find((k: { id: string }) => k.id === a.key!.id).revoked_at;
    assert.ok(at);
    const again = await api.revoke(a.external_id, a.key!.id);
    assert.equal(again.statusCode, 200);
    assert.equal(again.json().keys.find((k: { id: string }) => k.id === a.key!.id).revoked_at, at);
    assert.deepEqual([await status(a.key!.secret), await status(b.key!.secret)], [401, 200]);
  });

  test('five live keys at most; expired and revoked ones do not count', async () => {
    for (let i = 0; i < 4; i++) assert.equal((await api.newKey(a.external_id)).statusCode, 201);
    const sixth = await api.newKey(a.external_id);
    assert.deepEqual([sixth.statusCode, sixth.json().error], [409, 'limit_reached']);
    await api.revoke(a.external_id, a.key!.id);
    assert.equal((await api.newKey(a.external_id)).statusCode, 201);
    assert.equal((await api.newKey(a.external_id)).json().error, 'limit_reached');
    await withTenantTx(a.account_id, (tx) => tx.update(agentTokens).set({ expiresAt: new Date(0) }));
    const fresh = await api.newKey(a.external_id);
    assert.equal(fresh.statusCode, 201);
    assert.equal(await status(fresh.json().key.secret), 200);
  });

  test("another account's key, an unknown one and a malformed one are not_found", async () => {
    const b: PartnerAccount = (await api.open(spa({ external_id: randomUUID() }))).json();
    for (const id of [b.key!.id, randomUUID(), 'nope']) {
      const res = await api.revoke(a.external_id, id);
      assert.deepEqual([res.statusCode, res.json().error], [404, 'not_found']);
    }
    assert.equal(await status(b.key!.secret), 200);
    assert.equal((await api.newKey(randomUUID())).json().error, 'not_found');
    const other = partnerClient(app, (await makePartner('other')).token);
    assert.equal((await other.newKey(a.external_id)).json().error, 'not_found');
    assert.equal((await other.revoke(a.external_id, a.key!.id)).json().error, 'not_found');
    assert.equal(await status(a.key!.secret), 200);
  });
});
