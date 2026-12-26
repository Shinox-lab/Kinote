// Erasing a closed partner account on real Postgres 17, as the kinote_app role (pnpm test:pg): the function's
// rights (it switches triggers off) and its locks behave differently there than in PGlite.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { InMemoryObjectStorage } from '@kinote/shared';
import { closeDb, initDb } from '../src/index.js';
import { runPartnerPurge } from '../../../apps/worker/src/partnerPurge.js';
import { buildTestApp } from '../../../apps/api/test/support/testkit.js';
import { makePartner, partnerClient, PUBLIC_URL, signInPerson, spa } from '../../../apps/api/test/support/partnerkit.js';

const APP_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!APP_URL)('partner erase on real Postgres', () => {
  const key = `purge-${randomUUID().slice(0, 8)}`;
  let owner: pg.Client;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: process.env.TEST_DATABASE_MIGRATE_URL });
    await owner.connect();
    initDb({ url: APP_URL!, max: 6 });
  });
  afterAll(async () => {
    for (const t of ['partner_events', 'partner_credentials'])
      await owner.query(`DELETE FROM ${t} WHERE partner_id = (SELECT id FROM partners WHERE key = $1)`, [key]);
    await owner.query('DELETE FROM partners WHERE key = $1', [key]);
    await owner.query('DELETE FROM users WHERE email = $1', [`partner-${key}@partners.invalid`]);
    await owner.end();
    await closeDb();
  });

  it('two workers at once erase a due account once, and leave no row behind', async () => {
    const app = buildTestApp({ publicUrl: PUBLIC_URL });
    const api = partnerClient(app, (await makePartner(key)).token);
    const externalId = randomUUID();
    const id = (await api.open(spa({ external_id: externalId }))).json().account_id as string;
    const { userId } = await signInPerson(app, api, externalId);
    // A link to set a new password, as someone with a login of their own may have waiting.
    await owner.query("INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, 'reset', now() + interval '1 hour')", [randomUUID(), userId]);
    await api.close(externalId);
    await owner.query("UPDATE partner_accounts SET closed_at = now() - interval '31 days' WHERE workspace_id = $1", [id]);
    const storage = new InMemoryObjectStorage();
    await storage.put(id, 'x/file.pdf', new Uint8Array([1]), 'application/pdf');

    const errors: unknown[] = [];
    const log = { error: (obj: object) => void errors.push(obj) };
    const runs = await Promise.all([runPartnerPurge({ storage, log }), runPartnerPurge({ storage, log })]);

    expect(errors).toEqual([]);
    expect(runs.map((r) => r.erased).sort()).toEqual([0, 1]);
    const { rows } = await owner.query(
      "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'"
    );
    for (const { table_name } of rows) {
      const { rowCount } = await owner.query(`SELECT 1 FROM "${table_name}" WHERE tenant_id = $1`, [id]);
      expect(rowCount, table_name).toBe(0);
    }
    expect((await owner.query('SELECT 1 FROM tenants WHERE id = $1', [id])).rowCount).toBe(0);
    expect((await owner.query('SELECT 1 FROM users WHERE id = $1', [userId])).rowCount).toBe(0);
    expect((await owner.query('SELECT 1 FROM partner_people WHERE user_id = $1', [userId])).rowCount).toBe(0);
    expect((await owner.query('SELECT 1 FROM email_tokens WHERE user_id = $1', [userId])).rowCount).toBe(0);
    expect((await api.read(externalId)).statusCode).toBe(404);
  });
});
