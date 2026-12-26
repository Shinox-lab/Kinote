// Migration 0067 gives accounts opened earlier their Internal space, on a database that stops at 0066 first.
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

describe('the Internal space of an earlier account', () => {
  const before = fs.mkdtempSync(path.join(os.tmpdir(), 'kinote-0066-'));
  const client = new PGlite({ extensions: { vector, pg_trgm } });
  const ids = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, randomUUID()])) as Record<string, string>;
  const id = ids('service', 'person', 'plain', 'agent', 'otherAgent', 'tenant', 'space', 'website', 'clashTenant', 'clashSpace', 'clashWebsite', 'clashAgent', 'ordinary', 'ordinarySpace');
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await client.query<T>(sql, params)).rows;

  beforeAll(async () => {
    fs.cpSync(MIGRATIONS, before, { recursive: true });
    const file = path.join(before, 'meta/_journal.json');
    const journal = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...journal, entries: journal.entries.filter((e: { idx: number }) => e.idx <= 66) }));
    await migrate(drizzle({ client }), { migrationsFolder: before });

    for (const u of ['service', 'person', 'plain']) await q("INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, '!')", [id[u], `${u}@partners.invalid`, u]);
    const tenant = async (t: string, slug: string, spaces: Array<[string, string, string]>) => {
      await q('INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $2)', [id[t], slug]);
      for (const [s, name, sl] of spaces) await q("INSERT INTO spaces (id, tenant_id, name, slug, kind, quiet_seconds, created_by) VALUES ($1, $2, $3, $4, 'normal', 20, $5)", [id[s] ?? randomUUID(), id[t], name, sl, id.service]);
    };
    await tenant('tenant', 'spa', [['space', 'Spa', 'knowledge'], ['website', 'Website', 'website']]);
    // This client is called Internal, and someone had made a space at the address too.
    await tenant('clashTenant', 'clash', [['clashSpace', 'INTERNAL', 'knowledge'], ['clashWebsite', 'Website', 'website'], ['none', 'Old notes', 'internal']]);
    await tenant('ordinary', 'ordinary', [['ordinarySpace', 'Clinic', 'clinic']]);
    const grant = (t: string, s: string, type: string, who: string, role: string) =>
      q('INSERT INTO space_grants (tenant_id, space_id, principal_type, principal_id, role) VALUES ($1, $2, $3, $4, $5)', [id[t], id[s], type, id[who], role]);
    await grant('tenant', 'space', 'agent', 'agent', 'editor');
    await grant('tenant', 'space', 'agent', 'otherAgent', 'viewer');
    await grant('tenant', 'space', 'user', 'person', 'editor');
    await grant('tenant', 'space', 'user', 'plain', 'viewer');
    await grant('tenant', 'website', 'user', 'person', 'viewer');
    const [partner] = await q<{ id: string }>("INSERT INTO partners (key, name, service_user_id) VALUES ('xx', 'xx', $1) RETURNING id", [id.service]);
    for (const [t, s, w, g] of [['tenant', 'space', 'website', 'agent'], ['clashTenant', 'clashSpace', 'clashWebsite', 'clashAgent']]) {
      const [account] = await q<{ id: string }>(
        "INSERT INTO partner_accounts (partner_id, external_id, workspace_id, space_id, website_space_id, agent_id, folders, template_key, template_version) VALUES ($1, $2, $3, $4, $5, $6, '{}', 'salon', 1) RETURNING id",
        [partner!.id, randomUUID(), id[t!], id[s!], id[w!], id[g!]]
      );
      if (t === 'tenant') await q("INSERT INTO partner_people (account_id, person_ref, user_id) VALUES ($1, 'p-1', $2)", [account!.id, id.person]);
    }
    await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS });
  }, 60_000);
  afterAll(async () => {
    await client.close();
    fs.rmSync(before, { recursive: true });
  });
  const internal = async (t: string) => (await q('SELECT s.id, s.name, s.slug, s.kind, s.review_required, s.quiet_seconds FROM spaces s JOIN partner_accounts a ON a.internal_space_id = s.id WHERE a.workspace_id = $1', [id[t]]))[0]!;

  it('each account gets one, under a free name and address', async () => {
    expect(await internal('tenant')).toEqual({ id: expect.any(String), name: 'Internal', slug: 'internal', kind: 'normal', review_required: false, quiet_seconds: 20 });
    expect(await internal('clashTenant')).toMatchObject({ name: 'Internal pages', slug: 'internal-pages' });
  });
  it("only the partner's people get into it: no key, and nobody else", async () => {
    const { id: space } = await internal('tenant');
    expect(await q('SELECT principal_type, principal_id, role FROM space_grants WHERE space_id = $1', [space])).toEqual([{ principal_type: 'user', principal_id: id.person, role: 'editor' }]);
  });
  it('a workspace that is not a partner account is left alone', async () => {
    expect(await q('SELECT name FROM spaces WHERE tenant_id = $1', [id.ordinary])).toEqual([{ name: 'Clinic' }]);
  });
});
