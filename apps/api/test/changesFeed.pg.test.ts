// The changes feed on real Postgres 17 (pnpm test:pg): writers that overlap. A transaction that starts first and ends
// last must not be passed by; PGlite has one connection, so only here can that happen.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { eq } from 'drizzle-orm';
import { closeDb, documentChanges, documents, initDb, withTenantTx } from '@kinote/db';
import { readChanges, type ChangesCursor, type DocumentChange } from '../src/pages/changes.js';
import { agentWorld, type AgentWorld } from './support/mcpkit.js';
import { buildTestApp } from './support/testkit.js';

const APP_URL = process.env.TEST_DATABASE_URL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!APP_URL)('the changes feed while several write', () => {
  let app: ReturnType<typeof buildTestApp>;
  let w: AgentWorld;
  const read = async (cursor: ChangesCursor | null, limit = 100) =>
    (await withTenantTx(w.tenant.id, (tx) => readChanges(tx, { tenantId: w.tenant.id, agentId: w.agentId, spaceIds: [w.open.id], cursor, limit })))!;
  const drain = async (cursor: ChangesCursor | null, limit?: number) => {
    const changes: DocumentChange[] = [];
    for (;;) {
      const page = await read(cursor, limit);
      changes.push(...page.changes);
      cursor = page.next;
      if (!page.hasMore) return { changes, cursor };
    }
  };
  const page = async (title: string) => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.ownerHeaders, payload: { space_id: w.open.id, parent_id: null, title, slug: randomUUID().slice(0, 8), markdown: 'x' } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };
  /** Renames a page in a transaction that stays open for `holdMs` after the change. */
  const rename = (id: string, title: string, holdMs: number, changed?: () => void) =>
    withTenantTx(w.tenant.id, async (tx) => {
      await tx.update(documents).set({ title }).where(eq(documents.id, id));
      changed?.();
      await sleep(holdMs);
    });

  beforeAll(async () => {
    initDb({ url: APP_URL!, max: 14 });
    app = buildTestApp({});
    w = await agentWorld(app, `changes-${randomUUID().slice(0, 8)}`);
  });
  afterAll(async () => {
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

  it('a slow change that began before a quick one is not skipped', async () => {
    const [slow, quick] = [await page('Slow'), await page('Quick')];
    const { cursor } = await drain(null);
    let began = () => {};
    const started = new Promise<void>((r) => (began = r));
    const writing = rename(slow, 'Slow, renamed', 400, began);
    await started;
    await rename(quick, 'Quick, renamed', 0);
    const during = await drain(cursor);
    await writing;
    const after = await drain(during.cursor);
    const ids = [...during.changes, ...after.changes].map((c) => c.documentId);
    expect(ids.sort()).toEqual([slow, quick].sort());
  });

  it('a list begun while a change is being written still leads to that change', async () => {
    const id = await page('Before');
    let began = () => {};
    const started = new Promise<void>((r) => (began = r));
    const writing = rename(id, 'After', 300, began);
    await started;
    const list = await drain(null);
    expect(list.changes.find((c) => c.documentId === id)?.title).toBe('Before');
    await writing;
    expect((await drain(list.cursor)).changes.filter((c) => c.documentId === id)).toMatchObject([{ type: 'renamed', title: 'After' }]);
  });

  it('eight writers at once: a reader polling all the while gets every change, once', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => page(`Writer ${i}`)));
    let { cursor } = await drain(null);
    const begun = { ...cursor };
    let writing = true;
    const got: DocumentChange[] = [];
    const reader = (async () => {
      while (writing) {
        const out = await drain(cursor, 7);
        got.push(...out.changes);
        cursor = out.cursor;
        await sleep(5);
      }
    })();
    await Promise.all(ids.map(async (id, i) => {
      for (let n = 0; n < 40; n++) await rename(id, `Writer ${i} title ${n}`, Math.floor(Math.random() * 30));
    }));
    writing = false;
    await reader;
    got.push(...(await drain(cursor)).changes);
    expect(got).toHaveLength(8 * 40);
    for (const id of ids) expect(got.filter((c) => c.documentId === id)).toHaveLength(40);
    // The same from the start again, and nothing recorded is left out.
    expect((await drain(begun)).changes).toHaveLength(8 * 40);
    const rows = await withTenantTx(w.tenant.id, (tx) => tx.select({ id: documentChanges.id }).from(documentChanges).where(eq(documentChanges.type, 'renamed')));
    expect(rows.length).toBeGreaterThanOrEqual(8 * 40);
  });
});
