import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { getDb, partnerCredentials, users } from '@kinote/db';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { agentWorld, mcpRequest } from './support/mcpkit.js';
import { bearer } from './support/sourcekit.js';
import { makePartner } from './support/partnerkit.js';
import { createPartner, credentialsOf, issueCredential, revokeCredential } from '../src/partner/credentials.js';
import { resetPasswordLink } from '../src/cli/resetPassword.js';
import { requestLimit } from '../src/usageLimits.js';

describe('partner credentials', () => {
  let app: ReturnType<typeof buildTestApp>;
  useTestDb();
  beforeEach(() => {
    app = buildTestApp();
    app.get('/test/partner', { config: { auth: 'partner' } }, async (req) => req.partner);
    app.get('/test/partner-limited', { config: { auth: 'partner' }, onRequest: requestLimit('partner-test', 2) }, async () => ({ ok: true }));
  });

  const hit = (token: string, url = '/test/partner') => app.inject({ method: 'GET', url, headers: bearer(token) });

  test('a credential signs in as its partner; two work side by side; a revoked one stops', async () => {
    const p = await makePartner('shinox');
    const second = await issueCredential('shinox');
    const me = (await hit(p.token)).json();
    assert.equal(me.partnerKey, 'shinox');
    assert.equal(me.partnerId, p.partnerId);
    assert.equal(me.credentialId, p.credentialId);
    assert.equal((await hit(second.token)).statusCode, 200);
    await revokeCredential(p.credentialId);
    assert.equal((await hit(p.token)).statusCode, 401);
    assert.equal((await hit(second.token)).statusCode, 200);
  });

  test('a credential opens nothing else, and nothing else opens partner routes', async () => {
    const p = await makePartner('shinox');
    const w = await agentWorld(app, 'pa');
    assert.equal((await mcpRequest(app, p.token, 'tools/list')).status, 401);
    const headers = { ...bearer(p.token), 'x-tenant-id': w.tenant.id };
    assert.equal((await app.inject({ url: '/api/v1/agents', headers })).statusCode, 401);
    const other = await makePartner('other');
    // Another partner's id with this one's secret, and a wrong last character.
    const crossed = `${other.token.split('.')[0]}.${p.token.split('.')[1]}`;
    const wrong = p.token.slice(0, -1) + (p.token.endsWith('A') ? 'B' : 'A');
    for (const t of [w.token, w.owner.token, 'nonsense', crossed, wrong]) {
      const res = await hit(t);
      assert.deepEqual([res.statusCode, res.json().error], [401, 'unauthenticated']);
    }
    assert.equal((await app.inject({ url: '/test/partner' })).statusCode, 401);
  });

  test('the service user cannot sign in or reset a password', async () => {
    await makePartner('shinox');
    const [u] = await getDb().select().from(users).where(eq(users.email, 'partner-shinox@partners.invalid'));
    assert.equal(u!.passwordHash, '!');
    await assert.rejects(resetPasswordLink(u!.email, undefined));
  });

  test('only the hash is stored, and the list shows no secret', async () => {
    const p = await makePartner('shinox');
    const secret = p.token.split('.')[1]!;
    assert.ok(!JSON.stringify(await getDb().select().from(partnerCredentials)).includes(secret));
    await hit(p.token);
    const [row] = await credentialsOf('shinox');
    assert.equal(row!.prefix, secret.slice(0, 8));
    assert.ok(row!.lastUsedAt);
    assert.ok(!JSON.stringify(row).includes(secret));
  });

  test('a limit counts per partner, whichever credential is used', async () => {
    const p = await makePartner('shinox');
    const second = await issueCredential('shinox');
    const other = await makePartner('other');
    assert.equal((await hit(p.token, '/test/partner-limited')).statusCode, 200);
    assert.equal((await hit(second.token, '/test/partner-limited')).statusCode, 200);
    const third = await hit(p.token, '/test/partner-limited');
    assert.equal(third.statusCode, 429);
    assert.ok(third.headers['retry-after']);
    assert.equal((await hit(other.token, '/test/partner-limited')).statusCode, 200);
  });

  test('the server command refuses a bad or used key and an unknown partner or credential', async () => {
    await createPartner('shinox', 'Shinox');
    await assert.rejects(createPartner('shinox', 'Again'), /already/);
    await assert.rejects(createPartner('Bad Key', 'x'), /key/);
    await assert.rejects(issueCredential('nobody'), /no partner/);
    await assert.rejects(revokeCredential('00000000-0000-4000-8000-000000000000'), /no live credential/);
  });
});
