import { describe, test, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, exports, jobs, tenantBilling, withTenantTx } from '@kinote/db';
import { InMemoryObjectStorage } from '@kinote/shared';
import { ExportListSchema, ExportSchema } from '@kinote/contracts';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { waitForBuild } from '../../worker/src/export/run.js';
import { bootstrapTenant, buildTestApp, signUpMember, useTestDb } from './support/testkit.js';

/** The workspace export routes: admins start, list and download whole-workspace exports. */
describe('workspace export routes', () => {
  const storage = new InMemoryObjectStorage();
  const app = buildTestApp({ storage });
  useTestDb();

  async function world(slug = 'acme-co') {
    const { tenant, headers, owner } = await bootstrapTenant(app, { name: 'Acme Co', slug });
    const member = await signUpMember(app, tenant.id, 'member');
    const req = (method: 'GET' | 'POST', url: string, h = headers) => app.inject({ method, url, headers: h });
    return { tenant, headers, owner, member, req };
  }

  /** Runs the export job and the build it starts. */
  async function build(tenantId: string) {
    await runPendingJobsForTenant(tenantId, { storage });
    await waitForBuild();
  }

  test('member gets 403 on all three routes', async () => {
    const w = await world();
    const started = await w.req('POST', '/api/v1/exports');
    const id = started.json().id as string;
    for (const [method, url] of [
      ['POST', '/api/v1/exports'],
      ['GET', '/api/v1/exports'],
      ['GET', `/api/v1/exports/${id}/download`],
    ] as const) {
      expect((await w.req(method, url, w.member.headers)).statusCode, url).toBe(403);
    }
  });

  test('admin starts an export: 202, queued, one job enqueued', async () => {
    const w = await world();
    const res = await w.req('POST', '/api/v1/exports');
    expect(res.statusCode, res.body).toBe(202);
    const body = ExportSchema.parse(res.json());
    expect(body).toMatchObject({ status: 'queued', requested_by: { id: w.owner.userId }, progress: { done: 0, total: 0 } });
    const queued = await withTenantTx(w.tenant.id, (tx) =>
      tx.select().from(jobs).where(and(eq(jobs.tenantId, w.tenant.id), eq(jobs.queue, 'export.build')))
    );
    expect(queued.map((j) => [j.idempotencyKey, j.payload])).toEqual([[`export:${body.id}`, { exportId: body.id }]]);
    const audit = await withTenantTx(w.tenant.id, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.type, 'export.started')));
    expect(audit.map((a) => a.subjectId)).toEqual([body.id]);
  });

  test('starting twice returns the same export', async () => {
    const w = await world();
    const [a, b] = await Promise.all([w.req('POST', '/api/v1/exports'), w.req('POST', '/api/v1/exports')]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 202]);
    expect(a.json().id).toBe(b.json().id);
    const again = await w.req('POST', '/api/v1/exports');
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(a.json().id);
    const rows = await withTenantTx(w.tenant.id, (tx) => tx.select().from(exports));
    expect(rows).toHaveLength(1);
    const queued = await withTenantTx(w.tenant.id, (tx) => tx.select().from(jobs).where(eq(jobs.queue, 'export.build')));
    expect(queued).toHaveLength(1);
  });

  test('suspended workspace can start an export', async () => {
    const w = await world();
    await withTenantTx(w.tenant.id, (tx) =>
      tx
        .insert(tenantBilling)
        .values({ tenantId: w.tenant.id, state: 'suspended' })
        .onConflictDoUpdate({ target: tenantBilling.tenantId, set: { state: 'suspended' } })
    );
    expect((await w.req('POST', '/api/v1/exports')).statusCode).toBe(202);
    expect((await w.req('GET', '/api/v1/exports')).statusCode).toBe(200);
  });

  test('download streams the zip after the job ran', async () => {
    const w = await world();
    const id = (await w.req('POST', '/api/v1/exports')).json().id as string;
    expect((await w.req('GET', `/api/v1/exports/${id}/download`)).json().error).toBe('export_not_ready');
    await build(w.tenant.id);
    const list = ExportListSchema.parse((await w.req('GET', '/api/v1/exports')).json());
    expect(list.exports[0]).toMatchObject({ id, status: 'ready' });
    const res = await w.req('GET', `/api/v1/exports/${id}/download`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="acme-co-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.rawPayload.byteLength).toBe(list.exports[0]!.size_bytes);
    expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    const audit = await withTenantTx(w.tenant.id, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.type, 'export.downloaded')));
    expect(audit.map((a) => a.subjectId)).toEqual([id]);
  });

  test("only the admin who started an export can download it", async () => {
    const w = await world();
    const admin = await signUpMember(app, w.tenant.id, 'admin');
    const id = (await w.req('POST', '/api/v1/exports')).json().id as string;
    await build(w.tenant.id);
    const other = await w.req('GET', `/api/v1/exports/${id}/download`, admin.headers);
    expect(other.statusCode).toBe(403);
    expect(other.json().error).toBe('export_not_yours');
    expect((await w.req('POST', `/api/v1/exports/${id}/link`, admin.headers)).json().error).toBe('export_not_yours');
    // They still see it in the list, with who started it.
    const list = ExportListSchema.parse((await w.req('GET', '/api/v1/exports', admin.headers)).json());
    expect(list.exports[0]).toMatchObject({ id, requested_by: { id: w.owner.userId } });
  });

  test('a signed link downloads the zip without the bearer header', async () => {
    const w = await world();
    const id = (await w.req('POST', '/api/v1/exports')).json().id as string;
    expect((await w.req('POST', `/api/v1/exports/${id}/link`)).json().error).toBe('export_not_ready');
    await build(w.tenant.id);
    const link = await w.req('POST', `/api/v1/exports/${id}/link`);
    expect(link.statusCode, link.body).toBe(200);
    const { url, expires_at } = link.json() as { url: string; expires_at: string };
    expect(url).toMatch(/^\/api\/v1\/export-files\/[\w-]+\.[\w-]+$/);
    expect(new Date(expires_at).getTime()).toBeGreaterThan(Date.now());
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    // A forged or altered token is 404.
    expect((await app.inject({ method: 'GET', url: url.slice(0, -2) + 'xx' })).statusCode).toBe(404);
    // Demoted since the link was made: refused.
    const { memberships } = await import('@kinote/db');
    await withTenantTx(w.tenant.id, (tx) => tx.update(memberships).set({ role: 'member' }).where(eq(memberships.userId, w.owner.userId)));
    const { invalidateActor } = await import('../src/auth/actor.js');
    invalidateActor(w.tenant.id, w.owner.userId); // as the role-change route does
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(403);
  });

  test('expired export: list says expired, download 410', async () => {
    const w = await world();
    const id = (await w.req('POST', '/api/v1/exports')).json().id as string;
    await build(w.tenant.id);
    // Past its link but the expiry job has not run yet: still reported expired.
    await withTenantTx(w.tenant.id, (tx) => tx.update(exports).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(exports.id, id)));
    expect((await w.req('GET', '/api/v1/exports')).json().exports[0]).toMatchObject({ id, status: 'expired' });
    const res = await w.req('GET', `/api/v1/exports/${id}/download`);
    expect(res.statusCode).toBe(410);
    expect(res.json().error).toBe('export_expired');
  });

  test("another tenant's export id is 404", async () => {
    const a = await world('acme-co');
    const b = await world('other-co');
    const id = (await a.req('POST', '/api/v1/exports')).json().id as string;
    const res = await b.req('GET', `/api/v1/exports/${id}/download`);
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('export_not_found');
    expect((await b.req('GET', '/api/v1/exports/not-a-uuid/download')).statusCode).toBe(404);
  });

  test('a new export can start once the last one finished', async () => {
    const w = await world();
    const first = (await w.req('POST', '/api/v1/exports')).json().id as string;
    await build(w.tenant.id);
    const second = await w.req('POST', '/api/v1/exports');
    expect(second.statusCode).toBe(202);
    expect(second.json().id).not.toBe(first);
  });
});
