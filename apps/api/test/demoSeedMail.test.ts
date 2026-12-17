import { describe, expect, test } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import { documents, getDb, memberships, spaces, users, withTenantTx } from '@kinote/db';
import { MemoryMailer } from '../src/mail.js';
import { bootstrapTenant, buildTestApp, useTestDb } from './support/testkit.js';

// With mail configured, accepting an invitation needs a confirmed email (server.ts): the demo colleagues must have one.
describe('the demo seed on a server with mail', () => {
  const plain = buildTestApp();
  const app = buildTestApp({ mailer: new MemoryMailer() });
  useTestDb();

  test('the demo colleagues join the workspace', async () => {
    const w = await bootstrapTenant(plain, { name: 'Mail Co', slug: 'mail-co' });
    await getDb().update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, w.owner.userId));
    const start = await app.inject({ method: 'POST', url: '/api/v1/demo-seed', headers: w.headers });
    expect(start.statusCode, start.body).toBeLessThan(300);

    const joined = () =>
      withTenantTx(w.tenant.id, (tx) =>
        tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.tenantId, w.tenant.id), like(users.email, '%@demo.example')))
      );
    let status: { state: string; error?: string } = { state: 'running' };
    for (let i = 0; i < 400 && (await joined()).length < 3; i++) {
      status = (await app.inject({ method: 'GET', url: '/api/v1/demo-seed', headers: w.headers })).json();
      if (status.state === 'failed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(status.error).toBeUndefined();
    expect((await joined()).length).toBe(3);
  });

  test('the pages the seed makes are flagged as the demo\'s; one written meanwhile is not', async () => {
    const w = await bootstrapTenant(plain, { name: 'Busy Co', slug: 'busy-co' });
    const start = await plain.inject({ method: 'POST', url: '/api/v1/demo-seed', headers: w.headers });
    expect(start.statusCode, start.body).toBeLessThan(300);
    const docs = () => withTenantTx(w.tenant.id, (tx) => tx.select().from(documents));
    for (let i = 0; i < 400 && !(await docs()).some((d) => d.demo); i++) await new Promise((r) => setTimeout(r, 25));
    expect((await docs()).some((d) => d.demo)).toBe(true);

    const handbook = (await withTenantTx(w.tenant.id, (tx) => tx.select().from(spaces))).find((x) => x.kind === 'normal')!;
    const page = await plain.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: handbook.id, title: 'Real page', slug: 'real-page', markdown: 'Mine.' } });
    expect(page.statusCode, page.body).toBe(201);
    expect((await docs()).find((d) => d.id === page.json().id)?.demo).toBe(false);
  });
});
