# Partner accounts (Kinote) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One API call opens a client's Kinote workspace, folders and bot key; the same API renews keys, suspends, resumes and closes it.

**Architecture:** Partner routes under `/api/v1/partner` use their own sign-in (`auth: 'partner'`) and four global tables. Opening an account is one transaction that reuses today's workspace, space, agent, key and page functions, each given an optional `tx`. Suspension is a mark on the account row, read at agent sign-in; a daily worker sweep erases accounts closed for 30 days.

**Tech Stack:** Fastify, Drizzle and Postgres 17 (hand-written SQL migrations), Zod contracts, Vitest (PGlite, and real Postgres for `*.pg.test.ts`), tsx CLIs.

**Spec:** `docs/superpowers/specs/2026-12-24-partner-accounts-design.md`
**Companion plan:** Kinote-SaaS `docs/superpowers/plans/2026-12-24-partner-workspaces.md` (needs Task 7 here).
**Branch:** `feat/partner-accounts` (worktree `Kinote-partner`); land through a pull request, `main` is protected. Run `pnpm install` once first.

## Global Constraints

- Base path `/api/v1/partner`; snake_case fields; errors `{ "error": "<code>", "message": "<sentence>" }`.
- Statuses: `invalid_template` 400, `not_found` 404, `account_closed` 409, `limit_reached` 409, `suspended` 423.
- Keys: scopes exactly `['read', 'edit']`, 365 days, at most 5 live per account. Partner calls: 60 a minute per partner.
- Review off on the space, always-review off on the agent. Never change either column's default.
- Closed accounts are erased 30 days after closing, never sooner, and nothing else ever is.
- No secret in a log, URL, error, table or later answer: SHA-256 only, first 8 characters shown.
- No plan or price anywhere in the partner API.
- Workspaces that are not partner accounts behave exactly as before: the existing suites pass with no assertion loosened.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

- A client name with no Latin letters (`美丽水疗`), or named exactly `Inbox`: an account opens and keeps its name (Task 3).
- The same `external_id` in capitals: the same account, not a second one (Task 3).
- Every key already expired or revoked: a new key can still be issued (Task 4).
- A bot sending its question under a misspelt argument or tool name: the question is still not stored (Task 6).
- Restoring an account within 30 days: its content and folder ids are unchanged, its old keys stay dead (Task 5).

## File Structure

| File | Responsibility |
|---|---|
| `packages/db/migrations/0061_partner_accounts.sql`, `packages/db/src/schema/partners.ts` | The four tables |
| `packages/db/migrations/0062_partner_listing.sql` | `partner` in the console's listing |
| `packages/db/migrations/0063_partner_purge.sql` | The erase function |
| `packages/contracts/src/partner.ts` | Request and answer schemas |
| `apps/api/src/auth/partnerAuth.ts` | Credential sign-in |
| `apps/api/src/partner/templates.ts` | `salon`, `clinic`: folders and suggested topics |
| `apps/api/src/partner/accounts.ts` | Open, read, keys, suspend, resume, close, restore |
| `apps/api/src/partner/routes.ts` | Routes and the event log |
| `apps/api/src/cli/partner.ts` | Server commands |
| `apps/worker/src/partnerPurge.ts` | The daily erase sweep |
| `scripts/partner-check.ts`, `docs/partner-api.md` | Proof against a running Kinote; the document for partners |

---

### Task 1: Tables, credentials and the server command

**Files:**
- Create: migration `0061`, `packages/db/src/schema/partners.ts`, `apps/api/src/auth/partnerAuth.ts`, `apps/api/src/cli/partner.ts`, `apps/api/test/partnerAuth.test.ts`, `apps/api/test/support/partnerkit.ts`
- Modify: `packages/db/src/schema/index.ts`, `packages/db/migrations/meta/_journal.json`, `packages/db/test/migrations.test.ts`, `packages/contracts/src/errors.ts`, `apps/api/src/auth/agentTokens.ts`, `apps/api/src/auth/actor.ts`, `apps/api/src/server.ts`, `apps/api/src/usageLimits.ts`, `package.json`

**Interfaces — Produces:**
- `partners` (id, key unique, name, serviceUserId, maxAccounts default 500, createdAt)
- `partnerCredentials` (id, partnerId, tokenHash unique, tokenPrefix, createdAt, lastUsedAt, revokedAt)
- `partnerEvents` (id, partnerId, credentialId null for server commands, action, externalId, workspaceId, outcome, createdAt)
- `partnerAccounts` (id, partnerId, externalId uuid, workspaceId unique, spaceId, agentId, folders jsonb, templateKey, templateVersion, suspendedAt, closedAt, createdAt; unique `(partner_id, external_id)`)
- `mintPartnerCredential(partnerId: string): { token; hash; prefix }`, `parsePartnerCredential(raw: string): { partnerId: string; hash: string } | null`; token `lwptr_<partner id without dashes>.<secret>`
- `AuthMode` gains `'partner'`; `req.partner: { partnerId: string; partnerKey: string; credentialId: string; serviceUserId: string } | null`
- `createPartner(key: string, name: string)`, `issueCredential(partnerKey: string): Promise<{ id: string; token: string }>`, `revokeCredential(id: string)`, `listCredentials(partnerKey: string)`, all exported from the CLI file
- Test kit: `makePartner(key?: string): Promise<{ partnerId: string; token: string; credentialId: string }>`

The column is `workspace_id`, not `tenant_id`: an account must be found before its tenant is known, so these tables are global (no RLS), like `sessions`. They hold ids only.

- [ ] **Step 1: Write the failing tests**

In `migrations.test.ts` add `partner_accounts`, `partner_credentials`, `partner_events`, `partners` to the sorted global list, with a comment giving the reason above. In `partnerAuth.test.ts`, with a test route `/test/partner` (`auth: 'partner'`):

```ts
test('a credential signs in as its partner; two work side by side; a revoked one stops', async () => {
  const p = await makePartner('shinox');
  const second = await issueCredential('shinox');
  assert.equal((await hit(p.token)).json().partnerKey, 'shinox');
  assert.equal((await hit(second.token)).statusCode, 200);
  await revokeCredential(p.credentialId);
  assert.equal((await hit(p.token)).statusCode, 401);
  assert.equal((await hit(second.token)).statusCode, 200);
});
test('a credential opens nothing else, and nothing else opens partner routes', async () => {
  const p = await makePartner('shinox');
  const w = await agentWorld(app, 'pa');
  assert.equal((await mcpRequest(app, p.token, 'tools/list')).status, 401);
  assert.equal((await app.inject({ url: '/api/v1/agents', headers: bearer(p.token) })).statusCode, 401);
  for (const t of [w.token, w.owner.token, 'nonsense', `${p.token.slice(0, -1)}_`]) assert.equal((await hit(t)).statusCode, 401);
});
test('the service user cannot sign in, reset a password or be mailed', async () => {
  await makePartner('shinox');
  const [u] = await getDb().select().from(users).where(eq(users.email, 'partner-shinox@partners.invalid'));
  assert.equal(u!.passwordHash, '!');
  await assert.rejects(resetPasswordLink(u!.email, undefined));
});
test('only the hash is stored', async () => {
  const p = await makePartner('shinox');
  assert.ok(!JSON.stringify(await getDb().select().from(partnerCredentials)).includes(p.token.split('.')[1]!));
});
```

- [ ] **Step 2: Run them.** `pnpm vitest run apps/api/test/partnerAuth.test.ts packages/db/test/migrations.test.ts` — FAIL (missing modules and tables).
- [ ] **Step 3: Write the migration and schema.** Partner `key` matches `^[a-z0-9-]{2,40}$` (CHECK). No foreign key from `partner_events` to accounts or tenants, so the log outlives an erased account.
- [ ] **Step 4: Add the five error codes** with the statuses above. Sentences: `invalid_template` "There is no template with that name."; `not_found` "No such account or key."; `account_closed` "This account is closed."; `limit_reached` "The limit for this has been reached."; `suspended` "This account is suspended."
- [ ] **Step 5: Implement sign-in.** Reuse the private `mint`/`parser` in `agentTokens.ts`. Move `last_used_at` at most once a minute, as agent keys do. Every failure is the same 401. `whoOf` in `usageLimits.ts` counts `partner:<id>` when `req.partner` is set.
- [ ] **Step 6: Implement the CLI** as `pnpm partner <create|issue|revoke|list>`, in the style of `resetPassword.ts`. `create` makes the service user `partner-<key>@partners.invalid`, password hash `'!'`. `issue` prints the token once.
- [ ] **Step 7: Run the tests from Step 2 and `pnpm typecheck`.** PASS.
- [ ] **Step 8: Commit** `feat(partner): partner tables, credentials and the server command`.

### Task 2: Let the existing functions share a transaction

**Files:**
- Modify: `apps/api/src/routes/foundations.ts`, `apps/api/src/routes/agents.ts`, `apps/api/src/routes/pages.ts`
- Test: `apps/api/test/openInOneTx.test.ts`

**Interfaces — Produces** (behaviour without the new argument is unchanged):
- `insertTenantWithInbox(tx: DbTransaction, userId: string, input: unknown, o?: { billingUrl?: string; skipFreeLimit?: boolean }): Promise<CreateTenantResponse>`; `createTenantWithInbox` becomes a transaction around it
- A trailing optional `tx?: DbTransaction`, passed as `withTenantTx`'s third argument, on `createSpace`, `upsertSpaceGrant`, `createAgent`, `issueAgentToken`, `createPage`

- [ ] **Step 1: Write the failing test**

```ts
test('everything made in one transaction goes when it fails', async () => {
  const owner = await signUp(app, { email: 'one-tx@example.test' });
  await assert.rejects(getDb().transaction(async (tx) => {
    const t = await insertTenantWithInbox(tx, owner.userId, { name: 'A', slug: 'one-tx' }, { skipFreeLimit: true });
    const actor = { tenantId: t.tenant.id, principalType: 'user', principalId: owner.userId, tenantRole: 'owner' } as const;
    const space = await createSpace(actor, { name: 'A', slug: 'knowledge' }, tx);
    const agent = await createAgent(actor, { name: 'Bot' }, tx);
    await upsertSpaceGrant(actor, space.id, { principal_type: 'agent', principal_id: agent.id, role: 'editor' }, tx);
    await issueAgentToken(actor, agent.id, { name: 'k', scopes: ['read', 'edit'], expires_in_days: 365 }, tx);
    await createPage(actor, { space_id: space.id, title: 'Files', slug: 'files' }, tx);
    throw new Error('stop');
  }), /stop/);
  const mine = rowsOf(await getDb().execute(sql`SELECT * FROM my_tenants(${owner.userId}::uuid)`));
  assert.equal(mine.length, 0);
});
```

- [ ] **Step 2: Run it.** `pnpm vitest run apps/api/test/openInOneTx.test.ts` — FAIL.
- [ ] **Step 3: Make the changes.**
- [ ] **Step 4: Run the new test and `pnpm vitest run apps/api`.** All PASS, no existing test edited.
- [ ] **Step 5: Commit** `refactor(api): workspace, space, agent, key and page creation can share a transaction`.

### Task 3: Open and read an account

**Files:**
- Create: `packages/contracts/src/partner.ts` (exported from `index.ts`), `apps/api/src/partner/{templates,accounts,routes}.ts`, `apps/api/test/partnerAccounts.test.ts`, `apps/api/test/partnerAccounts.pg.test.ts`
- Modify: `apps/api/src/server.ts`

**Interfaces — Consumes:** Task 1 `req.partner`, tables; Task 2 functions.
**Interfaces — Produces:**
- `OpenAccountSchema`: `external_id` UUID lowercased, `name` 1–120, `template` string, `timezone` a zone `Intl.DateTimeFormat` accepts
- `PartnerAccountSchema` / `type PartnerAccount`: exactly the spec's `201` body (`key: null` when none was made)
- `TEMPLATES: Record<'salon' | 'clinic', { version: 1; suggestedTopics: { key: string; title: string }[] }>`, `FOLDERS`
- `type Partner = NonNullable<FastifyRequest['partner']>`
- `openAccount(p: Partner, input: unknown, o: { publicUrl: string }): Promise<{ created: boolean; account: PartnerAccount }>`
- `readAccount(p: Partner, externalId: string, o: { publicUrl: string }): Promise<PartnerAccount>`
- `partnerRoute(action: string, handler)` in `routes.ts`: applies `requestLimit('partner', 60)` and writes one `partner_events` row per call with outcome `ok` or the error code. A failed event write is logged and never fails the call.

Folders, all empty: `topics` "Typed topics", `website` "Website", `files` "Files", and under Files `treatments` "Treatments", `care_guides` "Care guides", `promotions` "Promotions", `policies` "Policies". Topics are the spec request's table: 15 for both, 4 more for `clinic`, 2 more for `salon`; keys are the titles in snake_case. The full list with keys goes in `templates.ts`:

> Both: About us; First visit; Booking; Cancellation and late arrival; Payment and deposits; Getting there and parking; Preparing; Aftercare; What it feels like; How often to come back; Who it isn't for (`who_it_isnt_for`); Pregnancy; Under 18; Packages and refunds; Privacy. Clinic: Who does the treatment, and their qualifications; Consultation before treatment; Medicines and conditions to tell us about; Normal side effects, and when to contact us. Salon: Patch tests and allergies; Choosing between similar treatments.

- [ ] **Step 1: Write the failing tests** (`open(body)` posts with a partner token; `spa` is a valid body)

```ts
test('one call gives a working key: write, index, search', async () => {
  const res = await open(spa());
  assert.equal(res.statusCode, 201, res.body);
  const a = PartnerAccountSchema.parse(res.json());
  assert.equal(a.state, 'ready');
  assert.deepEqual(Object.keys(a.folders), ['topics', 'website', 'files', 'treatments', 'care_guides', 'promotions', 'policies']);
  const made = await callToolFull(app, a.key!.secret, 'kinote_create', { title: 'Parking', under: a.folders.topics, markdown: 'Free parking behind the shop.' });
  assert.equal(made.structured.state, 'indexing');           // not waiting for review
  await runPendingJobsForTenant(a.account_id);
  assert.match((await callTool(app, a.key!.secret, 'kinote_search', { query: 'parking' })).text, /behind the shop/);
});
test('the key is narrow and lasts a year', async () => {
  const a = (await open(spa())).json();
  const [t] = await withTenantTx(a.account_id, (tx) => tx.select().from(agentTokens));
  assert.deepEqual(t!.scopes, ['read', 'edit']);
  assert.ok(Math.abs(t!.expiresAt!.getTime() - Date.now() - 365 * 86_400_000) < 60_000);
});
test('a repeat returns the same account with no secret, whatever else it says', async () => {
  const first = (await open(spa())).json();
  const again = await open({ ...spa(), external_id: spa().external_id.toUpperCase(), name: 'Other', template: 'clinic' });
  assert.equal(again.statusCode, 200);
  assert.deepEqual({ id: again.json().account_id, key: again.json().key, name: again.json().space.name, t: again.json().template.key },
    { id: first.account_id, key: null, name: 'Test Spa', t: 'salon' });
  assert.ok(!again.body.includes(first.key.secret));
});
test('a new account answers no question, not even its folder names', async () => {
  const a = (await open(spa())).json();
  await runPendingJobsForTenant(a.account_id);
  for (const query of ['Typed topics', 'Website', 'Files', 'Promotions', 'Policies'])
    for (const find of ['passages', 'pages'])
      assert.match((await callTool(app, a.key.secret, 'kinote_search', { query, find })).text, /^No (passages|pages) match/m);
});
test.each(['美丽水疗', 'Inbox', '💅'])('a client called %s opens and keeps the name', async (name) => {
  const res = await open({ ...spa(), name });
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().space.name, name);
});
test('bad input', async () => {
  assert.equal((await open({ ...spa(), template: 'gym' })).json().error, 'invalid_template');
  assert.equal((await open({ ...spa(), timezone: 'Mars/Base' })).json().error, 'validation_failed');
  assert.equal((await open({ ...spa(), external_id: '7' })).json().error, 'validation_failed');
});
test('another partner sees not_found, and may use the same external_id', async () => {
  await open(spa());
  const other = await makePartner('other');
  assert.deepEqual([(await read(other.token, spa().external_id)).statusCode, (await read(other.token, spa().external_id)).json().error], [404, 'not_found']);
  assert.equal((await open(spa(), other.token)).statusCode, 201);
});
test('past the partner allowance: limit_reached', async () => {
  await getDb().update(partners).set({ maxAccounts: 1 });
  await open(spa());
  assert.equal((await open({ ...spa(), external_id: randomUUID() })).json().error, 'limit_reached');
});
```

Also: the 61st partner call in a minute answers 429 `rate_limited` with `retry-after`; a `partner_events` row exists for each success and failure, and none contains a secret; a tenant default of one free workspace per owner does not stop a second account.
Half-made accounts: `vi.mock` `createPage` to throw on the 1st, 4th and 7th call; after each, no tenant, space, agent or account row remains, and the next real call returns `201` with `reviewRequired: false`.
In `partnerAccounts.pg.test.ts`: ten parallel identical creates give one `201`, nine `200`, one tenant.

- [ ] **Step 2: Run them.** `pnpm vitest run apps/api/test/partnerAccounts.test.ts` — FAIL.
- [ ] **Step 3: Implement templates, contracts and `openAccount`.** One `getDb().transaction`: `pg_advisory_xact_lock(hashtext('partner:' || partner_id || ':' || external_id))`, return the existing row if any, count open accounts against the allowance under a second lock on the partner row, then Task 2's functions acting as the service user, then the account row. Workspace slug: `slugFrom(name)` (export it from `internal.ts`) cut to 35 characters plus `-` and 6 random hex characters. Space slug `knowledge`. The Inbox space already holds the name `Inbox`; for a client with exactly that name, rename the Inbox space to `Inbox (private)` in the same transaction. Agent name `Booking bot`. `mcp_url` is `PUBLIC_URL` + `/mcp`; without `PUBLIC_URL` answer `internal_error` before making anything.
- [ ] **Step 4: Implement the routes** `POST /accounts` (201 or 200) and `GET /accounts/:external_id`. An id that is not a UUID is `not_found`.
- [ ] **Step 5: Run both suites.** `pnpm vitest run apps/api/test/partnerAccounts.test.ts`; then with the local stack up (docs/operations.md, "Local stack") `pnpm test:pg apps/api/test/partnerAccounts.pg.test.ts`. PASS.
- [ ] **Step 6: Commit** `feat(partner): open and read an account in one call`.

### Task 4: Keys

**Files:** Modify `apps/api/src/partner/{accounts,routes}.ts`; Test `apps/api/test/partnerKeys.test.ts`

**Interfaces — Produces:** `issueKey(p, externalId, o)` and `revokeKey(p, externalId, keyId, o)`, both returning `Promise<PartnerAccount>`; `POST …/keys` 201, `DELETE …/keys/:key_id` 200.

- [ ] **Step 1: Write the failing tests**

```ts
test('two keys work together; the revoked one fails at once', async () => {
  const a = (await open(spa())).json();
  const b = (await newKey(a)).json();
  assert.deepEqual([await works(a.key.secret), await works(b.key.secret)], [200, 200]);
  assert.equal((await revoke(a, a.key.id)).statusCode, 200);
  assert.equal((await revoke(a, a.key.id)).statusCode, 200);
  assert.deepEqual([await works(a.key.secret), await works(b.key.secret)], [401, 200]);
});
test('five live keys at most; dead ones do not count', async () => {
  const a = (await open(spa())).json();
  for (let i = 0; i < 4; i++) assert.equal((await newKey(a)).statusCode, 201);
  assert.equal((await newKey(a)).json().error, 'limit_reached');
  await withTenantTx(a.account_id, (tx) => tx.update(agentTokens).set({ expiresAt: new Date(0) }));
  assert.equal((await newKey(a)).statusCode, 201);
});
test("another account's key id is not_found", async () => {
  const a = (await open(spa())).json();
  const b = (await open({ ...spa(), external_id: randomUUID() })).json();
  assert.equal((await revoke(a, b.key.id)).json().error, 'not_found');
  assert.equal(await works(b.key.secret), 200);
});
```

- [ ] **Step 2: Run.** `pnpm vitest run apps/api/test/partnerKeys.test.ts` — FAIL.
- [ ] **Step 3: Implement**, locking the account row `FOR UPDATE` before counting live keys, and reusing `issueAgentToken` / `revokeAgentToken`. Map their `agent_not_found` to `not_found`.
- [ ] **Step 4: Run.** PASS. **Step 5: Commit** `feat(partner): issue and revoke keys`.

### Task 5: Suspend, resume, close, restore

**Files:** Modify `apps/api/src/partner/{accounts,routes}.ts`, `apps/api/src/auth/actor.ts`, `apps/api/src/server.ts`, `apps/api/src/cli/partner.ts`; Test `apps/api/test/partnerLifecycle.test.ts`

**Interfaces — Produces:** `suspendAccount`, `resumeAccount`, `closeAccount` `(p, externalId, o): Promise<PartnerAccount>`; `restoreAccount(partnerKey: string, externalId: string): Promise<void>` (CLI `restore <partner> <external_id>`); `AgentAuth.partnerAccount: boolean`; `KEEP_CLOSED_DAYS = 30`, exported from `packages/db/src/schema/partners.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
test('suspended refuses every bot call; resumed, everything is there', async () => {
  const a = await withPage('Parking', 'Free parking behind the shop.');
  assert.equal((await act(a, 'suspend')).json().state, 'suspended');
  const res = await mcpRequest(app, a.key.secret, 'tools/call', { name: 'kinote_search', arguments: { query: 'parking' } });
  assert.deepEqual([res.status, res.body.error, res.headers['www-authenticate']], [423, 'suspended', undefined]);
  assert.equal((await act(a, 'suspend')).statusCode, 200);
  assert.equal((await act(a, 'resume')).json().state, 'ready');
  assert.match((await callTool(app, a.key.secret, 'kinote_search', { query: 'parking' })).text, /behind the shop/);
});
test("the console's billing push does not lift a suspension", async () => {
  const a = await opened(); await act(a, 'suspend');
  await putBillingState(a.account_id, { state: 'ok', manageUrl: null });
  assert.equal(await works(a.key.secret), 423);
});
test('a wrong or revoked key of a suspended account is still a plain 401', async () => {
  const a = await opened(); await revoke(a, a.key.id); await act(a, 'suspend');
  assert.equal(await works(a.key.secret), 401);
});
test('closing stops keys at once and keeps content 30 days', async () => {
  const a = await opened();
  const c = (await close(a)).json();
  assert.equal(c.state, 'closed');
  assert.ok(Math.abs(Date.parse(c.content_kept_until) - Date.now() - 30 * 86_400_000) < 60_000);
  assert.equal(await works(a.key.secret), 401);
  assert.equal((await close(a)).json().content_kept_until, c.content_kept_until);
  for (const r of [await open(spa()), await newKey(a), await act(a, 'suspend'), await act(a, 'resume')]) assert.equal(r.json().error, 'account_closed');
  assert.equal((await read(a)).json().state, 'closed');
});
test('restore brings content and folder ids back, not the old keys', async () => {
  const a = await withPage('Parking', 'Free parking behind the shop.');
  await close(a); await restoreAccount('shinox', a.external_id);
  const k = (await newKey(a)).json();
  assert.deepEqual(k.folders, a.folders);
  assert.equal(await works(a.key.secret), 401);
  assert.match((await callTool(app, k.key.secret, 'kinote_search', { query: 'parking' })).text, /behind the shop/);
});
```

Also: a download link made before suspension answers 423 while suspended.

- [ ] **Step 2: Run.** `pnpm vitest run apps/api/test/partnerLifecycle.test.ts` — FAIL.
- [ ] **Step 3: Enforce at sign-in.** `agentActorWhere` left-joins `partner_accounts` on the workspace. After the usual checks pass, a suspended account throws `AppError('suspended')`; `partnerAccount` is whether the row exists. The auth hook sends `www-authenticate` only with `unauthenticated`.
- [ ] **Step 4: Implement the four actions.** Close: revoke all live keys, set `tenants.deleted_at` and slug `deleted-<id>`, set `closed_at`, then after commit `invalidateTenantActors`, `invalidateTreeCache` and the collab revoke, as the delete-workspace route does. Restore: clear both dates and give a fresh random slug; refuse an account that is not closed. Resuming calls `releaseHeldIndexJobs`. `content_kept_until` is `closed_at` + `KEEP_CLOSED_DAYS`.
- [ ] **Step 5: Run it, plus `agentAuth`, `mcpDownload` and `mcpEndpoint` tests.** PASS. **Step 6: Commit** `feat(partner): suspend, resume, close and restore`.

### Task 6: Don't store what people ask

**Files:** Modify `apps/api/src/mcp/tool.ts`; Test `apps/api/test/partnerSearchText.test.ts`

**Interfaces — Consumes:** `AgentAuth.partnerAccount` (Task 5). **Produces:** `auditArgs(toolName: string, args: unknown, partnerAccount: boolean): unknown`, used in place of `cutArgs(rawArgs ?? {})`.

- [ ] **Step 1: Write the failing test**

```ts
test('a partner client\'s question is stored nowhere, however it is sent', async () => {
  const a = await opened(); const q = 'zebra-pregnancy-question';
  for (const [tool, args] of [['kinote_search', { query: q, limit: 3 }], ['kinote_ask', { question: q }], ['kinote_search', { q }], ['kinote_serch', { query: q }], ['kinote_search', q]] as const)
    await mcpRequest(app, a.key.secret, 'tools/call', { name: tool, arguments: args });
  const rows = await withTenantTx(a.account_id, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.type, 'mcp.tool_call')));
  assert.ok(rows.length >= 4);
  assert.ok(!JSON.stringify(rows).includes(q));
  assert.deepEqual((rows[0]!.payload as any).args, { limit: 3 });
});
test('an ordinary workspace keeps its log as it is', async () => {
  const w = await agentWorld(app, 'plain');
  await callTool(app, w.token, 'kinote_search', { query: 'hello' });
  assert.deepEqual((await lastToolCall(w.tenant.id)).args, { query: 'hello' });
});
```

- [ ] **Step 2: Run.** FAIL. **Step 3: Implement:** for a partner account, `kinote_search` and `kinote_ask` keep only the keys `find`, `space`, `limit`; a name that is not a known tool keeps no arguments and is stored as `unknown`, and its refusal text is stored as `No such tool.`; other tools are unchanged.
- [ ] **Step 4: Run it with `mcpEndpoint` and `mcpSearch` tests.** PASS. **Step 5: Commit** `feat(partner): search text is not stored for partner accounts`.

### Task 7: Tell the console, and give the service user no seat and no mail

**Files:** Create migration `0062`; Modify `packages/contracts/src/internal.ts`, `apps/api/src/routes/internal.ts`, `packages/core/src/usage/capacity.ts`, `packages/shared/src/email/mailer.ts`, `docs/control-plane-api.md`; Test `apps/api/test/partnerListing.test.ts`, `apps/api/test/internalApi.test.ts` (additions)

**Interfaces — Produces:** `InternalTenantSchema.partner: z.string().nullable().optional()`, "the partner's key, or null"; in both the listing and the detail.

- [ ] **Step 1: Write the failing tests**

```ts
test('the listing and the detail name the partner, with no owner email and no seat', async () => {
  const a = await opened(); const w = await agentWorld(app, 'plain');
  const byId = new Map((await listTenants()).map((t) => [t.id, t]));
  assert.deepEqual(pick(byId.get(a.account_id)!, ['partner', 'ownerEmail', 'seats']), { partner: 'shinox', ownerEmail: null, seats: 0 });
  assert.equal(byId.get(w.tenant.id)!.partner, null);
  assert.deepEqual(pick(await tenantDetail(a.account_id), ['partner', 'ownerEmail', 'seats']), { partner: 'shinox', ownerEmail: null, seats: 0 });
});
test('mail to an .invalid address is never attempted', async () => {
  const mailer = new MemoryMailer(/* as other tests construct it */);
  assert.equal(await trySend(mailer, composeMail(mailer, 'partner-shinox@partners.invalid', content), log), false);
  assert.equal(mailer.sent.length, 0);
});
```

- [ ] **Step 2: Run.** FAIL. **Step 3: Implement.** Recreate `cp_list_tenants` as in `0041` plus `partner text` (joined through `partner_accounts`), skipping users whose email ends `.invalid` and hash is `'!'` in both the owner and seat subqueries. Same rule in `ownerEmail()` and `countSeats`. `trySend` returns false for `.invalid` without sending or logging.
- [ ] **Step 4: Run those tests, `internalApi`, `limitNotices` and `packages/core`.** PASS. **Step 5: Commit** `feat(partner): the console learns which workspaces are a partner's`.

### Task 8: Erase closed accounts after 30 days

**Files:** Create migration `0063`, `apps/worker/src/partnerPurge.ts`, `apps/worker/src/schedule.ts`, `apps/worker/test/partnerPurge.test.ts`, `packages/db/test/partnerPurge.pg.test.ts`; Modify `packages/shared/src/objectStorage.ts`, `apps/worker/src/limitNotices.ts`, `apps/worker/src/main.ts`

**Interfaces — Produces:** `ObjectStorage.deleteAll(tenantId: string): Promise<number>` (S3: list by prefix `<tenantId>/`, page by page, batch delete); SQL `purge_partner_workspace(p_tenant uuid)`; `runPartnerPurge(deps: { storage: ObjectStorage; now: Date; log: Log }): Promise<{ erased: number }>`; `scheduleSweep` (today's `scheduleLimitNotices`, moved and renamed; its own log text says "sweep failed", and its test only changes the import), run daily and once at start.

- [ ] **Step 1: Write the failing tests**

```ts
test('erases a due account: rows, files and the account itself', async () => {
  const a = await closedDaysAgo(31); await storage.put(a.account_id, 'x/file.pdf', bytes, 'application/pdf');
  const other = await closedDaysAgo(1); await storage.put(other.account_id, 'x/keep.pdf', bytes, 'application/pdf');
  assert.deepEqual(await runPartnerPurge({ storage, now: new Date(), log }), { erased: 1 });
  assert.equal(await rowsAnywhere(a.account_id), 0);          // every table with tenant_id or workspace_id, except partner_events
  await assert.rejects(storage.get(a.account_id, `${a.account_id}/x/file.pdf`));
  assert.ok(await storage.get(other.account_id, `${other.account_id}/x/keep.pdf`));
  assert.equal((await open({ ...spa(), external_id: a.external_id })).statusCode, 201);
});
test.each([['open', opened], ['closed 29 days', () => closedDaysAgo(29)], ['an ordinary deleted workspace', deletedPlain]])(
  'the database refuses %s', async (_n, make) => {
    const id = tenantIdOf(await make());
    await assert.rejects(withTenantTx(id, (tx) => tx.execute(sql`SELECT purge_partner_workspace(${id}::uuid)`)), /not due/);
  });
test('files that will not delete leave the rows for tomorrow', async () => {
  const a = await closedDaysAgo(31);
  assert.deepEqual(await runPartnerPurge({ storage: failing, now: new Date(), log }), { erased: 0 });
  assert.ok(await rowsAnywhere(a.account_id) > 0);
});
```

- [ ] **Step 2: Run.** FAIL.
- [ ] **Step 3: Write the function** on the pattern of `wipe_demo_workspace` (0056): SECURITY DEFINER, current tenant only, lock the account row, `RAISE EXCEPTION 'purge_partner_workspace: not due'` unless a `partner_accounts` row has `closed_at <= now() - interval '30 days'` and the tenant has `deleted_at`; then delete from every table with `tenant_id`, then the account row, then the tenant. The date is the database's own `now()`, never an argument. Never delete users. REVOKE from PUBLIC, GRANT EXECUTE to `kinote_app`.
- [ ] **Step 4: Implement `deleteAll`, the sweep and the schedule.** Files first, then rows. One account failing is logged and the others go on. The sweep does not depend on the mailer.
- [ ] **Step 5: Run the worker and db suites, then `pnpm test:pg packages/db/test/partnerPurge.pg.test.ts`** (the first test again, on real Postgres with the app role). PASS.
- [ ] **Step 6: Commit** `feat(partner): erase accounts 30 days after closing`.

### Task 9: Two clients can never meet

**Files:** Test `apps/api/test/partnerIsolation.test.ts`

- [ ] **Step 1: Write the test.** Two accounts both called "Glow Spa", each with a page, a file and a folder. With A's key, call **every** tool in `ALL_TOOLS` that the key may use, giving B's page, file, space, folder and version ids in every id argument (full id and the 8-character short form). Assert: no answer contains any of B's text, titles or ids beyond the one sent; every call with B's id is a refusal; the refusal for B's id equals the refusal for a random UUID once the ids are blanked. Fail the test if a tool in `ALL_TOOLS` has no case, so a new tool cannot be missed.
- [ ] **Step 2: Run.** `pnpm vitest run apps/api/test/partnerIsolation.test.ts` — expected PASS, since the database already separates workspaces. A failure is a real leak: stop and fix it before going on.
- [ ] **Step 3: Commit** `test(partner): one client's key reaches nothing of another's`.

### Task 10: Documents and the check against a running Kinote

**Files:** Create `docs/partner-api.md`, `scripts/partner-check.ts`; Modify `docs/operations.md`, `package.json` (`partner:check`)

- [ ] **Step 1: Write `docs/partner-api.md`** for the booking platform: calls, example, error table, limits (60 search, read and browse a minute; 30 creates and deletes a minute; 50 MB a file; marked "defaults, confirmed for production on <date>" at release), that `suspended` arrives as HTTP 423 rather than an MCP answer, that search text is not stored in Kinote but does reach the embedding provider, and that a credential can make a key that reads an account.
- [ ] **Step 2: Write the operations section** "Partner accounts": the CLI commands, replacing a credential without downtime, restoring an account, the 30-day erase (the storage user needs permission to list), and running a second worker.
- [ ] **Step 3: Write `scripts/partner-check.ts`.** `pnpm partner:check run --url <base>` reads `PARTNER_CREDENTIAL` from the environment, never an argument; opens test accounts named `ZZ Partner check`, runs the spec's tests 1, 2, 4, 5, 6, 7 and 8, does test 1 twenty times (search every 1.5 s, inside the limits), prints the median and slowest time to searchable, and closes its accounts even when a check fails. `snapshot --questions <file> --out <file>` and `compare` do test 9 with `CHECK_KEY`, comparing page ids and text in order. Exit code 1 on any failure.
- [ ] **Step 4: Run it against the local stack.** `pnpm stack:up`, make a partner, run the check. Expected: every line `ok`. Record the times in the pull request.
- [ ] **Step 5: Full run.** `pnpm typecheck && pnpm test && pnpm test:pg`. PASS.
- [ ] **Step 6: Commit** `docs(partner): API description, operations and a live check`.

## Release (with the owner)

1. Before deploying: `partner:check snapshot` with a Clinic key and a list of real questions.
2. Merge this, then the console plan (its contract pin needs this merge). Deploy both, in either order: nothing changes until a partner exists. Then `partner:check compare` on Clinic.
3. On the console, mark the Shinox account (companion plan). On the server, `pnpm partner create shinox "Shinox"`, then `issue shinox` for a test credential, handed over privately by the owner.
4. `partner:check run` against production. If the slowest of 20 is over 10 seconds, run a second worker and repeat.
5. Confirm the production limits, send `docs/partner-api.md`, issue the real credential, revoke the test one.
