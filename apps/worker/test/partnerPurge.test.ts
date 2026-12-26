import { beforeEach, describe, expect, it, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { getDb, partnerAccounts, partnerEvents, partnerPeople, partnerSignInLinks, rowsOf, sessions, tenants, users, withTenantTx } from '@kinote/db';
import { InMemoryObjectStorage } from '@kinote/shared';
import type { PartnerAccount } from '@kinote/contracts';
import { runPartnerPurge } from '../src/partnerPurge.js';
import { runPendingJobsForTenant } from '../src/runner.js';
import { restoreAccount } from '../../api/src/cli/partner.js';
import { bootstrapTenant, buildTestApp, useTestDb } from '../../api/test/support/testkit.js';
import { callTool } from '../../api/test/support/mcpkit.js';
import { makePartner, partnerClient, PUBLIC_URL, signInPerson, spa } from '../../api/test/support/partnerkit.js';

const DAY_MS = 86_400_000;
const bytes = new TextEncoder().encode('a price list');

describe('erasing closed partner accounts', () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  let storage: InMemoryObjectStorage;
  let errors: string[];
  const log = { error: (_obj: object, msg: string) => void errors.push(msg) };
  const purge = (over: { storage?: InMemoryObjectStorage } = {}) => runPartnerPurge({ storage, log, ...over });
  useTestDb();
  beforeEach(async () => {
    storage = new InMemoryObjectStorage();
    errors = [];
    app = buildTestApp({ publicUrl: PUBLIC_URL });
    api = partnerClient(app, (await makePartner('shinox')).token);
  });

  /** An account with an indexed page and a stored file. */
  const opened = async (): Promise<PartnerAccount & { objectKey: string }> => {
    const a: PartnerAccount = (await api.open(spa({ external_id: randomUUID() }))).json();
    await callTool(app, a.key!.secret, 'kinote_create', { title: 'Parking', under: a.folders.topics, markdown: 'Behind the shop.' });
    await runPendingJobsForTenant(a.account_id);
    const { objectKey } = await storage.put(a.account_id, 'x/file.pdf', bytes, 'application/pdf');
    return { ...a, objectKey };
  };
  const closedDaysAgo = async (days: number) => {
    const a = await opened();
    expect((await api.close(a.external_id)).statusCode).toBe(200);
    const at = new Date(Date.now() - days * DAY_MS);
    await getDb().update(partnerAccounts).set({ closedAt: at }).where(eq(partnerAccounts.workspaceId, a.account_id));
    await withTenantTx(a.account_id, (tx) => tx.update(tenants).set({ deletedAt: at }).where(eq(tenants.id, a.account_id)));
    return a;
  };
  /** Rows of the workspace in every table that can hold one, the workspace and account rows included. */
  const rowsAnywhere = (id: string) =>
    withTenantTx(id, async (tx) => {
      const names = rowsOf<{ name: string }>(
        await tx.execute(sql`SELECT c.table_name AS name FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'`)
      );
      expect(names.length).toBeGreaterThan(20);
      let n = 0;
      for (const { name } of names) {
        const [row] = rowsOf<{ n: number }>(await tx.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(name)} WHERE tenant_id = ${id}::uuid`));
        n += row!.n;
      }
      n += (await tx.select().from(tenants).where(eq(tenants.id, id))).length;
      return n + (await tx.select().from(partnerAccounts).where(eq(partnerAccounts.workspaceId, id))).length;
    });

  it('erases a due account: rows, files and the account itself; the others stay whole', async () => {
    const due = await closedDaysAgo(31);
    const recent = await closedDaysAgo(29);
    const open = await opened();
    const [recentRows, openRows] = [await rowsAnywhere(recent.account_id), await rowsAnywhere(open.account_id)];
    expect(await rowsAnywhere(due.account_id)).toBeGreaterThan(20);

    expect(await purge()).toEqual({ erased: 1 });

    expect(await rowsAnywhere(due.account_id)).toBe(0);
    await expect(storage.get(due.account_id, due.objectKey)).rejects.toThrow();
    for (const [a, rows] of [[recent, recentRows], [open, openRows]] as const) {
      expect(await rowsAnywhere(a.account_id)).toBe(rows);
      expect((await storage.get(a.account_id, a.objectKey)).bytes).toEqual(bytes);
    }
    expect(errors).toEqual([]);
    // The service user, who owns the other accounts, and the log of what was done both stay.
    expect(await getDb().select().from(users).where(eq(users.email, 'partner-shinox@partners.invalid'))).toHaveLength(1);
    const events = await getDb().select().from(partnerEvents).where(eq(partnerEvents.externalId, due.external_id));
    expect(events.map((e) => [e.action, e.outcome])).toContainEqual(['account.erase', 'ok']);
    // Nothing is left to do, and the client can start afresh.
    expect(await purge()).toEqual({ erased: 0 });
    const again = await api.open(spa({ external_id: due.external_id }));
    expect(again.statusCode).toBe(201);
    expect(again.json().account_id).not.toBe(due.account_id);
  });

  it('erases the people let into it, their links and sessions; another client\'s people stay', async () => {
    const [due, other] = [await opened(), await opened()];
    const gone = await signInPerson(app, api, due.external_id);
    const stays = await signInPerson(app, api, other.external_id);
    // A link nobody opened.
    expect((await api.link(due.external_id, { person_ref: 'p-2', name: 'Ben' })).statusCode).toBe(201);
    const at = new Date(Date.now() - 31 * DAY_MS);
    expect((await api.close(due.external_id)).statusCode).toBe(200);
    await getDb().update(partnerAccounts).set({ closedAt: at }).where(eq(partnerAccounts.workspaceId, due.account_id));
    await withTenantTx(due.account_id, (tx) => tx.update(tenants).set({ deletedAt: at }).where(eq(tenants.id, due.account_id)));
    expect(await getDb().select().from(partnerPeople)).toHaveLength(3);

    expect(await purge()).toEqual({ erased: 1 });

    expect((await getDb().select().from(partnerPeople)).map((p) => p.userId)).toEqual([stays.userId]);
    expect(await getDb().select().from(partnerSignInLinks)).toHaveLength(1);
    expect(await getDb().select().from(users).where(eq(users.id, gone.userId))).toHaveLength(0);
    expect((await getDb().select().from(users).where(sql`${users.email} LIKE 'person-%@partners.invalid'`)).map((u) => u.id)).toEqual([stays.userId]);
    expect((await getDb().select().from(sessions).where(eq(sessions.userId, stays.userId))).length).toBe(1);
    expect((await app.inject({ url: '/api/v1/spaces', headers: stays.headers })).statusCode).toBe(200);
  });

  it('files that will not delete leave the account for the next day, and do not stop the others', async () => {
    const stuck = await closedDaysAgo(32);
    const fine = await closedDaysAgo(31);
    const failing = Object.assign(Object.create(storage) as InMemoryObjectStorage, {
      deleteAll: async (tenantId: string) => {
        if (tenantId === stuck.account_id) throw new Error('storage is down');
        return storage.deleteAll(tenantId);
      },
    });
    const before = await rowsAnywhere(stuck.account_id);
    expect(await purge({ storage: failing })).toEqual({ erased: 1 });
    expect(await rowsAnywhere(stuck.account_id)).toBe(before);
    expect(await rowsAnywhere(fine.account_id)).toBe(0);
    expect(errors).toHaveLength(1);
    expect(await purge()).toEqual({ erased: 1 });
  });

  it('a workspace staff brought back by hand keeps its files and rows, whatever the account row says', async () => {
    const back = await closedDaysAgo(31);
    const due = await closedDaysAgo(31);
    await withTenantTx(back.account_id, (tx) => tx.update(tenants).set({ deletedAt: null }).where(eq(tenants.id, back.account_id)));
    const before = await rowsAnywhere(back.account_id);
    expect(await purge()).toEqual({ erased: 1 });
    expect((await storage.get(back.account_id, back.objectKey)).bytes).toEqual(bytes);
    expect(await rowsAnywhere(back.account_id)).toBe(before);
    expect(await rowsAnywhere(due.account_id)).toBe(0);
    // Staff hear of it, once a day.
    expect(errors).toHaveLength(1);
  });

  it('an account past its date can no longer be restored', async () => {
    const a = await closedDaysAgo(30);
    await expect(restoreAccount('shinox', a.external_id)).rejects.toThrow(/30 days/);
  });

  test.each([
    ['an open account', async () => (await opened()).account_id],
    ['one closed 29 days ago', async () => (await closedDaysAgo(29)).account_id],
    [
      'a closed account whose workspace is not deleted',
      async () => {
        const { account_id } = await closedDaysAgo(31);
        await withTenantTx(account_id, (tx) => tx.update(tenants).set({ deletedAt: null }).where(eq(tenants.id, account_id)));
        return account_id;
      },
    ],
    [
      'an ordinary deleted workspace',
      async () => {
        const w = await bootstrapTenant(app, { name: 'Plain', slug: 'plain' });
        await withTenantTx(w.tenant.id, (tx) => tx.update(tenants).set({ deletedAt: new Date(0) }).where(eq(tenants.id, w.tenant.id)));
        return w.tenant.id;
      },
    ],
  ])('the database itself refuses %s', async (_name, make) => {
    const id = await make();
    const before = await rowsAnywhere(id);
    const call = withTenantTx(id, (tx) => tx.execute(sql`SELECT public.purge_partner_workspace(${id}::uuid)`));
    await expect(call).rejects.toMatchObject({ cause: { message: expect.stringContaining('not due') } });
    expect(await rowsAnywhere(id)).toBe(before);
  });

  it('the database refuses a due account from inside another workspace', async () => {
    const due = await closedDaysAgo(31);
    const other = await opened();
    const call = withTenantTx(other.account_id, (tx) => tx.execute(sql`SELECT public.purge_partner_workspace(${due.account_id}::uuid)`));
    await expect(call).rejects.toMatchObject({ cause: { message: expect.stringContaining('not the current tenant') } });
  });
});
