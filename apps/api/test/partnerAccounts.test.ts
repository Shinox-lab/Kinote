import { describe, test, beforeEach } from 'vitest';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { agents, agentTokens, documents, getDb, partnerAccounts, partnerEvents, partners, spaceGrants, spaces, tenantDefaults, withTenantTx } from '@kinote/db';
import { PartnerAccountSchema, type PartnerAccount } from '@kinote/contracts';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { callTool, callToolFull, mcpRequest } from './support/mcpkit.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

describe('opening and reading a partner account', () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  useTestDb();
  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL });
    api = partnerClient(app, (await makePartner('shinox')).token);
  });

  const opened = async (body: object = spa()): Promise<PartnerAccount> => {
    const res = await api.open(body);
    assert.equal(res.statusCode, 201, res.body);
    return PartnerAccountSchema.parse(res.json());
  };

  test('one call gives a working key: write, index, search', async () => {
    const a = await opened();
    assert.equal(a.state, 'ready');
    assert.equal(a.mcp_url, `${PUBLIC_URL}/mcp`);
    assert.equal(a.content_kept_until, null);
    assert.deepEqual(Object.keys(a.folders), ['topics', 'website', 'files', 'treatments', 'care_guides', 'promotions', 'policies']);
    assert.equal(a.keys.length, 1);
    assert.equal(a.keys[0]!.id, a.key!.id);
    const made = await callToolFull(app, a.key!.secret, 'kinote_create', { title: 'Parking', under: a.folders.topics, markdown: 'Free parking behind the shop.' });
    assert.equal(made.isError, false, made.text);
    assert.equal(made.structured!.state, 'indexing');
    await runPendingJobsForTenant(a.account_id);
    assert.match((await callTool(app, a.key!.secret, 'kinote_search', { query: 'parking' })).text, /behind the shop/);
  });

  test('the key is narrow and lasts a year; nothing waits for review', async () => {
    const a = await opened();
    await withTenantTx(a.account_id, async (tx) => {
      const [t] = await tx.select().from(agentTokens);
      assert.deepEqual(t!.scopes, ['read', 'edit']);
      assert.ok(Math.abs(t!.expiresAt!.getTime() - Date.now() - 365 * 86_400_000) < 60_000);
      const [agent] = await tx.select().from(agents);
      assert.equal(agent!.alwaysReview, false);
      const [space] = await tx.select().from(spaces).where(eq(spaces.id, a.space.id));
      assert.equal(space!.reviewRequired, false);
      // Saved soon after typing stops, so the partner's dashboard shows an owner's edit within a minute.
      assert.equal(space!.quietSeconds, 20);
      const grants = await tx.select().from(spaceGrants);
      assert.deepEqual(grants.map((g) => [g.spaceId, g.principalId, g.role]), [a.space.id, a.website_space.id].map((id) => [id, agent!.id, 'editor']));
    });
  });

  test('the folders: seven empty pages, four of them under Files', async () => {
    const a = await opened();
    const rows = await withTenantTx(a.account_id, (tx) => tx.select().from(documents));
    const parentOf = Object.fromEntries(rows.map((r) => [r.title, r.parentId]));
    const files = a.folders.files;
    assert.deepEqual(parentOf, {
      'Typed topics': null, Website: null, Files: null,
      Treatments: files, 'Care guides': files, Promotions: files, Policies: files,
    });
  });

  test('the changes feed names the folder a page is in, and a person only when one did it', async () => {
    const a = await opened();
    const changes = async (cursor: string | null) =>
      (await callToolFull(app, a.key!.secret, 'kinote_changes', { cursor })).structured as { changes: Array<Record<string, unknown>>; next_cursor: string };
    const start = await changes(null);
    const treatments = start.changes.find((c) => c.page_id === a.folders.treatments);
    assert.deepEqual([start.changes.length, treatments!.folder, treatments!.by], [7, a.folders.files, 'other']);
    const made = (await callToolFull(app, a.key!.secret, 'kinote_create', { title: 'Peel', under: a.folders.treatments, markdown: 'A light peel.' })).structured!;
    await callToolFull(app, a.key!.secret, 'kinote_create', { title: 'Peel aftercare', under: made.page_id, markdown: 'Stay out of the sun.' });
    const now = await changes(start.next_cursor);
    assert.ok(now.changes.length >= 2);
    // The nearest folder, not Files above it; also for a page two levels down.
    assert.deepEqual([...new Set(now.changes.map((c) => `${c.folder} ${c.by}`))], [`${a.folders.treatments} this_agent`]);
  });

  test('a repeat returns the same account with no secret, whatever else it says', async () => {
    const first = await opened();
    const again = await api.open(spa({ external_id: spa().external_id.toUpperCase(), name: 'Other', template: 'clinic' }));
    assert.equal(again.statusCode, 200, again.body);
    const b = PartnerAccountSchema.parse(again.json());
    assert.deepEqual([b.account_id, b.key, b.space.name, b.template.key], [first.account_id, null, 'Test Spa', 'salon']);
    assert.ok(!again.body.includes(first.key!.secret));
    const read = await api.read(spa().external_id);
    assert.deepEqual(read.json(), again.json());
    assert.equal((await mcpRequest(app, first.key!.secret, 'tools/list')).status, 200);
  });

  test('a new account answers no question, not even its folder names', async () => {
    const a = await opened();
    await runPendingJobsForTenant(a.account_id);
    for (const query of ['Typed topics', 'Website', 'Files', 'Treatments', 'Care guides', 'Promotions', 'Policies'])
      for (const find of ['passages', 'pages'])
        assert.match((await callTool(app, a.key!.secret, 'kinote_search', { query, find })).text, /^No (passages|pages) match/m);
  });

  test('the templates: 17 topics for a salon, 19 for a clinic, version 1', async () => {
    const salon = await opened();
    const clinic = await opened(spa({ external_id: randomUUID(), template: 'clinic' }));
    assert.deepEqual([salon.template.version, clinic.template.version], [1, 1]);
    const keys = (a: PartnerAccount) => a.template.suggested_topics.map((t) => t.key);
    assert.equal(keys(salon).length, 17);
    assert.equal(keys(clinic).length, 19);
    assert.equal(new Set(keys(clinic)).size, 19);
    assert.ok(keys(salon).includes('patch_tests_and_allergies') && !keys(clinic).includes('patch_tests_and_allergies'));
    assert.ok(keys(clinic).includes('consultation_before_treatment') && !keys(salon).includes('consultation_before_treatment'));
    assert.deepEqual(salon.template.suggested_topics.find((t) => t.key === 'who_it_isnt_for'), { key: 'who_it_isnt_for', title: "Who it isn't for" });
  });

  test.each(['美丽水疗', 'Inbox', '💅', 'x'.repeat(120)])('a client called %s opens and keeps the name', async (name) => {
    assert.equal((await opened(spa({ name }))).space.name, name);
  });

  test('bad input is refused before anything is made', async () => {
    const refused = async (body: object) => {
      const res = await api.open(body);
      return [res.statusCode, res.json().error];
    };
    assert.deepEqual(await refused(spa({ template: 'gym' })), [400, 'invalid_template']);
    assert.deepEqual(await refused(spa({ template: 'constructor' })), [400, 'invalid_template']);
    assert.deepEqual(await refused(spa({ timezone: 'Mars/Base' })), [400, 'validation_failed']);
    assert.deepEqual(await refused(spa({ external_id: '7' })), [400, 'validation_failed']);
    assert.deepEqual(await refused(spa({ name: '  ' })), [400, 'validation_failed']);
    assert.deepEqual(await refused({ ...spa(), plan: 'pro' }), [400, 'validation_failed']);
    assert.equal((await getDb().select().from(partnerAccounts)).length, 0);
  });

  test('another partner sees not_found, and may use the same external_id', async () => {
    const mine = await opened();
    const other = partnerClient(app, (await makePartner('other')).token);
    const hidden = await other.read(spa().external_id);
    const unknown = await other.read(randomUUID());
    assert.deepEqual([hidden.statusCode, hidden.body], [404, unknown.body]);
    assert.equal(hidden.json().error, 'not_found');
    assert.equal((await other.read('not-a-uuid')).json().error, 'not_found');
    const theirs = await other.open(spa());
    assert.equal(theirs.statusCode, 201);
    assert.notEqual(theirs.json().account_id, mine.account_id);
  });

  test('past the partner allowance: limit_reached, while a repeat still answers', async () => {
    await getDb().update(partners).set({ maxAccounts: 1 });
    await opened();
    const second = await api.open(spa({ external_id: randomUUID() }));
    assert.deepEqual([second.statusCode, second.json().error], [409, 'limit_reached']);
    assert.equal((await api.open(spa())).statusCode, 200);
  });

  test('the limit on free workspaces per owner does not apply', async () => {
    await getDb().insert(tenantDefaults).values({ plan: 'free', seats: 3, storageBytes: 1000, creditsPerMonth: 50, indexCreditsPerMonth: 20, maxFreePerOwner: 1 });
    await opened();
    await opened(spa({ external_id: randomUUID() }));
  });

  test('the 61st call in a minute is refused with Retry-After', async () => {
    for (let i = 0; i < 60; i++) assert.equal((await api.read(spa().external_id)).statusCode, 404);
    const res = await api.read(spa().external_id);
    assert.deepEqual([res.statusCode, res.json().error], [429, 'rate_limited']);
    assert.ok(Number(res.headers['retry-after']) > 0);
  });

  test('every call is recorded with its outcome, and no secret', async () => {
    const a = await opened();
    await api.open(spa({ template: 'gym' }));
    await api.read(randomUUID());
    const events = (await getDb().select().from(partnerEvents)).filter((e) => e.action.startsWith('account.'));
    assert.deepEqual(events.map((e) => [e.action, e.outcome]).sort(), [
      ['account.open', 'invalid_template'],
      ['account.open', 'ok'],
      ['account.read', 'not_found'],
    ]);
    const ok = events.find((e) => e.outcome === 'ok')!;
    assert.deepEqual([ok.externalId, ok.workspaceId, Boolean(ok.credentialId)], [spa().external_id, a.account_id, true]);
    assert.ok(!JSON.stringify(events).includes(a.key!.secret.split('.')[1]!));
  });

  test('without the public address set, nothing is made', async () => {
    const bare = partnerClient(buildTestApp(), (await makePartner('bare')).token);
    assert.equal((await bare.open()).json().error, 'internal_error');
    assert.equal((await getDb().select().from(partnerAccounts)).length, 0);
  });
});
