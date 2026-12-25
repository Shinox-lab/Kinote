import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { InMemoryObjectStorage } from '@kinote/shared';
import { getDb, partners } from '@kinote/db';
import type { PartnerAccount } from '@kinote/contracts';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { callTool, callToolFull, mcpRequest } from './support/mcpkit.js';
import { bearer } from './support/sourcekit.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';
import { restoreAccount } from '../src/cli/partner.js';

const CONTROL_PLANE = 'control-plane-token-0123456789abcdef';

describe('suspending, closing and restoring a partner account', () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  let a: PartnerAccount;
  useTestDb();
  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL, storage: new InMemoryObjectStorage(), controlPlaneTokens: [CONTROL_PLANE] });
    api = partnerClient(app, (await makePartner('shinox')).token);
    a = (await api.open()).json();
  });

  const search = (secret: string) => mcpRequest(app, secret, 'tools/call', { name: 'kinote_search', arguments: { query: 'parking' } });
  const status = async (secret: string) => (await search(secret)).status;
  const writeParking = async () => {
    await callToolFull(app, a.key!.secret, 'kinote_create', { title: 'Parking', under: a.folders.topics, markdown: 'Free parking behind the shop.' });
    await runPendingJobsForTenant(a.account_id);
  };

  test('suspended refuses every bot call; resumed, everything is there', async () => {
    await writeParking();
    const suspended = await api.suspend(a.external_id);
    assert.deepEqual([suspended.statusCode, suspended.json().state], [200, 'suspended']);
    const res = await search(a.key!.secret);
    assert.deepEqual([res.status, res.body.error, res.headers['www-authenticate']], [423, 'suspended', undefined]);
    assert.equal((await mcpRequest(app, a.key!.secret, 'tools/list')).status, 423);
    assert.equal((await api.suspend(a.external_id)).statusCode, 200);
    assert.equal((await api.read(a.external_id)).json().state, 'suspended');
    assert.equal((await api.resume(a.external_id)).json().state, 'ready');
    assert.equal((await api.resume(a.external_id)).statusCode, 200);
    assert.match((await callTool(app, a.key!.secret, 'kinote_search', { query: 'parking' })).text, /behind the shop/);
  });

  test("the console's billing push does not lift a suspension", async () => {
    await api.suspend(a.external_id);
    const pushed = await app.inject({
      method: 'PUT',
      url: `/internal/v1/tenants/${a.account_id}/billing-state`,
      headers: bearer(CONTROL_PLANE),
      payload: { state: 'ok', manageUrl: null },
    });
    assert.equal(pushed.statusCode, 200, pushed.body);
    assert.equal(await status(a.key!.secret), 423);
  });

  test('a revoked key of a suspended account is still a plain 401', async () => {
    await api.revoke(a.external_id, a.key!.id);
    assert.equal((await api.suspend(a.external_id)).json().state, 'suspended');
    const res = await search(a.key!.secret);
    assert.deepEqual([res.status, res.body.error], [401, 'unauthenticated']);
  });

  test('a key made while suspended works once resumed', async () => {
    await api.suspend(a.external_id);
    const res = await api.newKey(a.external_id);
    assert.equal(res.statusCode, 201);
    assert.equal(await status(res.json().key.secret), 423);
    await api.resume(a.external_id);
    assert.equal(await status(res.json().key.secret), 200);
  });

  test('a download link made before suspending stops while suspended, like any dead link', async () => {
    const made = await callToolFull(app, a.key!.secret, 'kinote_create', { title: 'Parking', under: a.folders.topics, markdown: 'Behind the shop.' });
    const given = await callToolFull(app, a.key!.secret, 'kinote_download', { page_id: made.structured!.page_id });
    const link = new URL(String(given.structured!.url)).pathname;
    const fetchLink = () => app.inject({ url: link });
    assert.equal((await fetchLink()).statusCode, 200);
    await api.suspend(a.external_id);
    const dead = await fetchLink();
    assert.deepEqual([dead.statusCode, dead.json()], [404, { error: 'not_found' }]);
    await api.resume(a.external_id);
    assert.equal((await fetchLink()).statusCode, 200);
  });

  test('closing stops keys at once and keeps content 30 days', async () => {
    const second = (await api.newKey(a.external_id)).json();
    const res = await api.close(a.external_id);
    assert.equal(res.statusCode, 200, res.body);
    const c: PartnerAccount = res.json();
    assert.equal(c.state, 'closed');
    assert.ok(Math.abs(Date.parse(c.content_kept_until!) - Date.now() - 30 * 86_400_000) < 60_000);
    assert.ok(c.keys.every((k) => k.revoked_at));
    assert.deepEqual([await status(a.key!.secret), await status(second.key.secret)], [401, 401]);
    assert.equal((await api.close(a.external_id)).json().content_kept_until, c.content_kept_until);
    const refused = [await api.open(spa()), await api.newKey(a.external_id), await api.suspend(a.external_id), await api.resume(a.external_id)];
    assert.deepEqual(refused.map((r) => [r.statusCode, r.json().error]), Array(4).fill([409, 'account_closed']));
    assert.equal((await api.read(a.external_id)).json().state, 'closed');
  });

  test('a closed account no longer counts against the allowance', async () => {
    await getDb().update(partners).set({ maxAccounts: 1 });
    assert.equal((await api.open(spa({ external_id: randomUUID() }))).json().error, 'limit_reached');
    await api.close(a.external_id);
    assert.equal((await api.open(spa({ external_id: randomUUID() }))).statusCode, 201);
  });

  test('restore brings content and folder ids back, not the old keys', async () => {
    await writeParking();
    await assert.rejects(restoreAccount('shinox', a.external_id), /not closed/);
    await api.close(a.external_id);
    await assert.rejects(restoreAccount('shinox', randomUUID()), /no account/);
    await restoreAccount('shinox', a.external_id);
    const k: PartnerAccount = (await api.newKey(a.external_id)).json();
    assert.equal(k.state, 'ready');
    assert.equal(k.content_kept_until, null);
    assert.deepEqual(k.folders, a.folders);
    assert.equal(await status(a.key!.secret), 401);
    assert.match((await callTool(app, k.key!.secret, 'kinote_search', { query: 'parking' })).text, /behind the shop/);
  });

  test('another partner can suspend or close nothing of ours', async () => {
    const other = partnerClient(app, (await makePartner('other')).token);
    for (const res of [await other.suspend(a.external_id), await other.resume(a.external_id), await other.close(a.external_id)])
      assert.deepEqual([res.statusCode, res.json().error], [404, 'not_found']);
    assert.equal(await status(a.key!.secret), 200);
  });
});
