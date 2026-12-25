// Opening a partner account on real Postgres 17 (pnpm test:pg): calls that really run at once. PGlite has one
// connection, so only here can two transactions meet.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { closeDb, getDb, initDb, partnerAccounts, partners } from '@kinote/db';
import { eq } from 'drizzle-orm';
import { buildTestApp } from './support/testkit.js';
import { credentialsOf, issueCredentialFor } from '../src/partner/credentials.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

const APP_URL = process.env.TEST_DATABASE_URL;

describe.skipIf(!APP_URL)('partner accounts on real Postgres', () => {
  const app = buildTestApp({ publicUrl: PUBLIC_URL });
  const key = `pg-${randomUUID().slice(0, 8)}`;
  let partnerId = '';
  let api: ReturnType<typeof partnerClient>;

  beforeAll(async () => {
    initDb({ url: APP_URL!, max: 12 });
    const p = await makePartner(key);
    partnerId = p.partnerId;
    api = partnerClient(app, p.token);
  });

  afterAll(async () => {
    // Everything this file made, on the test database only (triggers off, so order does not matter).
    const owner = new pg.Client({ connectionString: process.env.TEST_DATABASE_MIGRATE_URL });
    await owner.connect();
    const { rows } = await owner.query('SELECT workspace_id FROM partner_accounts WHERE partner_id = $1', [partnerId]);
    const ids = rows.map((r) => r.workspace_id);
    await owner.query("SET session_replication_role = 'replica'");
    const tables = await owner.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'");
    for (const { table_name } of tables.rows) await owner.query(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1)`, [ids]);
    await owner.query('DELETE FROM tenants WHERE id = ANY($1)', [ids]);
    for (const t of ['partner_accounts', 'partner_events', 'partner_credentials']) await owner.query(`DELETE FROM ${t} WHERE partner_id = $1`, [partnerId]);
    await owner.query('DELETE FROM partners WHERE id = $1', [partnerId]);
    await owner.query('DELETE FROM users WHERE email = $1', [`partner-${key}@partners.invalid`]);
    await owner.end();
    await closeDb();
  });

  it('ten calls at once for one client make one account, and one key', async () => {
    const body = spa({ external_id: randomUUID() });
    const answers = await Promise.all(Array.from({ length: 10 }, () => api.open(body)));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([...Array(9).fill(200), 201]);
    expect(new Set(answers.map((a) => a.json().account_id)).size).toBe(1);
    expect(answers.filter((a) => a.json().key !== null)).toHaveLength(1);
    expect((await api.read(body.external_id)).json().keys).toHaveLength(1);
  });

  it('calls at once for different clients never pass the allowance', async () => {
    const open = (await getDb().select().from(partnerAccounts).where(eq(partnerAccounts.partnerId, partnerId))).length;
    await getDb().update(partners).set({ maxAccounts: open + 2 }).where(eq(partners.id, partnerId));
    const answers = await Promise.all(Array.from({ length: 6 }, () => api.open(spa({ external_id: randomUUID() }))));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([201, 201, 409, 409, 409, 409]);
  });

  it('credentials asked for at once under a new key make one partner', async () => {
    const fresh = `${key}-new`;
    try {
      const made = await Promise.all(Array.from({ length: 6 }, () => issueCredentialFor(fresh, 'Acme')));
      expect(new Set(made.map((m) => m.token)).size).toBe(6);
      expect(await getDb().select().from(partners).where(eq(partners.key, fresh))).toHaveLength(1);
      expect(await credentialsOf(fresh)).toHaveLength(6);
    } finally {
      const owner = new pg.Client({ connectionString: process.env.TEST_DATABASE_MIGRATE_URL });
      await owner.connect();
      for (const t of ['partner_events', 'partner_credentials']) await owner.query(`DELETE FROM ${t} WHERE partner_id IN (SELECT id FROM partners WHERE key = $1)`, [fresh]);
      await owner.query('DELETE FROM partners WHERE key = $1', [fresh]);
      await owner.query('DELETE FROM users WHERE email = $1', [`partner-${fresh}@partners.invalid`]);
      await owner.end();
    }
  });
});
