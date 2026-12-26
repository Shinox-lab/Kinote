// Migration 0066 moves the Website folder of accounts opened earlier into a space of its own, on a database that
// stops at 0065 first.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

describe('moving the Website folder of an earlier account', () => {
  const before = fs.mkdtempSync(path.join(os.tmpdir(), 'kinote-0065-'));
  const client = new PGlite({ extensions: { vector, pg_trgm } });
  const id = Object.fromEntries(
    ['user', 'tenant', 'space', 'inbox', 'agent', 'person', 'website', 'page', 'deep', 'topics', 'other', 'version'].map((k) => [k, randomUUID()])
  ) as Record<string, string>;
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows;

  beforeAll(async () => {
    fs.cpSync(MIGRATIONS, before, { recursive: true });
    const file = path.join(before, 'meta/_journal.json');
    const journal = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...journal, entries: journal.entries.filter((e: { idx: number }) => e.idx <= 65) }));
    await migrate(drizzle({ client }), { migrationsFolder: before });

    await q("INSERT INTO users (id, email, name, password_hash) VALUES ($1, 'partner-x@partners.invalid', 'x', '!'), ($2, 'staff@example.com', 'Staff', 'h')", [id.user, id.person]);
    await q("INSERT INTO tenants (id, name, slug) VALUES ($1, 'Spa', 'spa')", [id.tenant]);
    await q("INSERT INTO spaces (id, tenant_id, name, slug, kind, quiet_seconds, created_by) VALUES ($1, $3, 'Website', 'knowledge', 'normal', 20, $4), ($2, $3, 'Inbox', 'inbox', 'inbox', 120, $4)", [id.space, id.inbox, id.tenant, id.user]);
    await q("INSERT INTO space_grants (tenant_id, space_id, principal_type, principal_id, role) VALUES ($1, $2, 'agent', $3, 'editor'), ($1, $2, 'user', $4, 'editor')", [id.tenant, id.space, id.agent, id.person]);
    for (const [doc, parent] of [['website', null], ['page', 'website'], ['deep', 'page'], ['topics', null], ['other', 'topics']] as const) {
      await q("INSERT INTO documents (id, tenant_id, space_id, parent_id, kind, title, position, created_by_type, created_by) VALUES ($1, $2, $3, $4, 'page', $5, 'a', 'agent', $6)", [id[doc], id.tenant, id.space, parent && id[parent], doc, id.agent]);
      await q("INSERT INTO pages (document_id, tenant_id, space_id, slug, ydoc_state) VALUES ($1, $2, $3, $4, ''::bytea)", [id[doc], id.tenant, id.space, doc]);
    }
    const [partner] = await q<{ id: string }>("INSERT INTO partners (key, name, service_user_id) VALUES ('xx', 'xx', $1) RETURNING id", [id.user]);
    await q("INSERT INTO partner_accounts (partner_id, external_id, workspace_id, space_id, agent_id, folders, template_key, template_version) VALUES ($1, $2, $3, $4, $5, $6, 'salon', 1)", [
      partner!.id, randomUUID(), id.tenant, id.space, id.agent, JSON.stringify({ website: id.website, topics: id.topics }),
    ]);
    await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS });
  }, 60_000);
  afterAll(async () => {
    await client.close();
    fs.rmSync(before, { recursive: true });
  });

  it('moves the folder and everything under it, with the same page ids, and nothing else', async () => {
    const [account] = await q<{ website_space_id: string }>('SELECT website_space_id FROM partner_accounts');
    const [space] = await q('SELECT name, slug, kind, review_required, quiet_seconds FROM spaces WHERE id = $1', [account!.website_space_id]);
    // The client itself is called Website, so its space takes another name.
    expect(space).toEqual({ name: 'Website pages', slug: 'website', kind: 'normal', review_required: false, quiet_seconds: 20 });
    for (const table of ['documents', 'pages']) {
      const key = table === 'pages' ? 'document_id' : 'id';
      const moved = await q<{ id: string }>(`SELECT ${key} AS id FROM ${table} WHERE space_id = $1`, [account!.website_space_id]);
      expect(moved.map((r) => r.id).sort(), table).toEqual([id.website, id.page, id.deep].sort());
    }
    expect(await q('SELECT id, parent_id FROM documents WHERE id = ANY ($1) ORDER BY title', [[id.website, id.page, id.deep]])).toEqual([
      { id: id.deep, parent_id: id.page },
      { id: id.page, parent_id: id.website },
      { id: id.website, parent_id: null },
    ]);
  });

  it('the key still edits there, and people who could edit the pages can now read them', async () => {
    const grants = await q('SELECT g.principal_id, g.role FROM space_grants g JOIN partner_accounts a ON a.website_space_id = g.space_id ORDER BY g.role');
    expect(grants).toEqual([{ principal_id: id.agent, role: 'editor' }, { principal_id: id.person, role: 'viewer' }]);
  });
});
