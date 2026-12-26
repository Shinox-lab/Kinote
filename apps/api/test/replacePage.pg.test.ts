// Replacing and creating pages on real Postgres 17 (pnpm test:pg): calls that really run at once, with a live editor.
// PGlite has one connection, so only here can they meet.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { eq } from 'drizzle-orm';
import { agents, closeDb, documents, initDb, withTenantTx } from '@kinote/db';
import { startCollabServer } from '../../collab/test/support/wsClient.js';
import { collabSettle, type CollabServer } from '../../collab/src/server.js';
import { InProcessCollabClient } from './support/inProcessCollab.js';
import { agentWorld, callToolFull, issueAgentToken, type AgentWorld } from './support/mcpkit.js';
import { buildTestApp, createAgent } from './support/testkit.js';

const APP_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!APP_URL)('pages changed by several at once on real Postgres', () => {
  let server: CollabServer;
  let collab: InProcessCollabClient;
  let app: ReturnType<typeof buildTestApp>;
  let w: AgentWorld;
  let token = '';
  const call = async (name: string, args: object) => {
    const res = await callToolFull(app, token, name, args);
    return { ...res, structured: res.structured as Record<string, any> | undefined };
  };

  beforeAll(async () => {
    // The default suite's config sets it; this suite has its own.
    process.env.COLLAB_TOKEN_SECRET ??= 'collab-token-secret-for-the-pg-tests-only';
    initDb({ url: APP_URL!, max: 12 });
    ({ server } = await startCollabServer(undefined, { debounceMs: 60_000, maxDebounceMs: 60_000 }));
    collab = new InProcessCollabClient(server);
    app = buildTestApp({ collab });
    w = await agentWorld(app, `replace-${randomUUID().slice(0, 8)}`);
  });

  // A new agent for each test: writes are limited to 30 a minute for each.
  beforeEach(async () => {
    const agentId = await createAgent(w.tenant.id, w.owner.userId, { name: `Agent ${randomUUID().slice(0, 8)}` });
    await withTenantTx(w.tenant.id, (tx) => tx.update(agents).set({ alwaysReview: false }).where(eq(agents.id, agentId)));
    const res = await app.inject({ method: 'POST', url: `/api/v1/spaces/${w.open.id}/grants`, headers: w.ownerHeaders, payload: { principal_type: 'agent', principal_id: agentId, role: 'editor' } });
    expect(res.statusCode, res.body).toBe(201);
    ({ token } = await issueAgentToken(w.tenant.id, agentId, { scopes: ['read', 'edit'] }));
  });

  afterAll(async () => {
    await collabSettle(server);
    await server.server.destroy();
    // Everything this file made, on the test database only (triggers off, so order does not matter).
    const owner = new pg.Client({ connectionString: process.env.TEST_DATABASE_MIGRATE_URL });
    await owner.connect();
    await owner.query("SET session_replication_role = 'replica'");
    const tables = await owner.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'");
    for (const { table_name } of tables.rows) await owner.query(`DELETE FROM "${table_name}" WHERE tenant_id = $1`, [w.tenant.id]);
    await owner.query('DELETE FROM tenants WHERE id = $1', [w.tenant.id]);
    await owner.query('DELETE FROM users WHERE id = $1', [w.owner.userId]);
    await owner.end();
    await closeDb();
  });

  it('five creates at once with one client_ref make one page', async () => {
    const all = await Promise.all(Array.from({ length: 5 }, () => call('kinote_create', { title: 'Once', under: 'Open', markdown: 'Text.', client_ref: 'once' })));
    expect(all.map((r) => r.isError), all.map((r) => r.text).join('\n')).toEqual(Array(5).fill(false));
    expect(all.filter((r) => r.structured!.created)).toHaveLength(1);
    expect(new Set(all.map((r) => r.structured!.page_id)).size).toBe(1);
    expect(await withTenantTx(w.tenant.id, (tx) => tx.select().from(documents).where(eq(documents.title, 'Once')))).toHaveLength(1);
  });

  it('of five replaces at once from one version one is written, and the rest are told', async () => {
    const page = (await call('kinote_create', { title: 'Race', under: 'Open', markdown: 'Start.' })).structured!;
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => call('kinote_replace_page', { page_id: page.page_id, base_version: 1, markdown: `Text ${i}.` })));
    const won = all.filter((r) => !r.isError);
    expect(won, all.map((r) => r.text).join('\n')).toHaveLength(1);
    for (const r of all.filter((x) => x.isError)) expect(r.structured).toMatchObject({ error: 'version_conflict', current: { version: 2, markdown: won[0]!.structured!.markdown } });
  });

  it('a program and a person writing the same page at the same time lose nothing', async () => {
    const page = (await call('kinote_create', { title: 'Shared', under: 'Open', markdown: 'Start.' })).structured!;
    const person = async () => {
      for (let i = 0; i < 10; i++) {
        await collab.applyBlockOps({
          tenantId: w.tenant.id, pageId: page.page_id, actor: { type: 'user', id: w.owner.userId }, source: 'human',
          ops: [{ op: 'insert_after', after: null, blocks: [{ id: randomUUID(), type: 'paragraph', props: {}, content: [{ type: 'text', text: `Person ${i}.`, styles: {} }], children: [] }] }],
        });
        await new Promise((r) => setTimeout(r, 40));
      }
    };
    let conflicts = 0;
    const program = async () => {
      let base = page.version as number;
      let text = page.markdown ?? 'Start.';
      for (let i = 0; i < 6; i++) {
        for (;;) {
          const res = await call('kinote_replace_page', { page_id: page.page_id, base_version: base, markdown: `${text}\n\nProgram ${i}.` });
          if (!res.isError) {
            ({ version: base, markdown: text } = res.structured as { version: number; markdown: string });
            break;
          }
          expect(res.structured?.error, res.text).toBe('version_conflict');
          conflicts++;
          ({ version: base, markdown: text } = res.structured!.current);
        }
      }
    };
    await Promise.all([person(), program()]);
    await collab.flush(`${w.tenant.id}:${page.page_id}`).catch(() => undefined);
    const full = (await call('kinote_read', { page_id: page.page_id, level: 'full' })).text;
    for (let i = 0; i < 10; i++) expect(full.split(`Person ${i}.`), full).toHaveLength(2);
    for (let i = 0; i < 6; i++) expect(full.split(`Program ${i}.`), full).toHaveLength(2);
    expect(conflicts).toBeGreaterThan(0);
  });
});
