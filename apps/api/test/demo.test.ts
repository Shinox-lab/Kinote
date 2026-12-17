import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { auditEvents, creditTopups, documents, getDb, memberships, pages, sessions, spaceGrants, spaces, tenantBilling, tenantDefaults, tenantLimits, tenants, tenantUsage, usageEvents, users, withTenantTx } from '@kinote/db';
import { asUser, bootstrapTenant, buildTestApp, signUp, useTestDb } from './support/testkit.js';

describe('leaving a workspace, and the demo content', () => {
  const app = buildTestApp();
  useTestDb();

  /** A workspace with two spaces; with `demo`, the demo content went into it `ago` ms ago (the spaces are the demo's). */
  async function demoWorld({ demo = true, ago = 0 } = {}) {
    const base = await bootstrapTenant(app, { name: 'Northwind Studio', slug: 'northwind' });
    for (const [slug, review] of [['engineering', false], ['clients', true]] as const) {
      const res = await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: base.headers, payload: { name: slug, slug, review_required: review } });
      assert.equal(res.statusCode, 201, res.body);
    }
    if (!demo) return base;
    // The demo went in after anything made above, and `ago` ms before now.
    await withTenantTx(base.tenant.id, (tx) =>
      tx.update(tenants).set({ demoSeededAt: new Date(Date.now() - ago) }).where(eq(tenants.id, base.tenant.id))
    );
    return base;
  }

  async function grantsOf(tenantId: string, userId: string) {
    return withTenantTx(tenantId, async (tx) => {
      const rows = await tx
        .select({ slug: spaces.slug, role: spaceGrants.role })
        .from(spaceGrants)
        .innerJoin(spaces, eq(spaces.id, spaceGrants.spaceId))
        .where(and(eq(spaceGrants.tenantId, tenantId), eq(spaceGrants.principalId, userId)));
      return Object.fromEntries(rows.map((r) => [r.slug, r.role]));
    });
  }

  /** A wipe refused by the database, for `reason` (drizzle wraps the Postgres error). */
  async function refused(run: Promise<unknown>, reason: RegExp) {
    await assert.rejects(run, (err: Error & { cause?: Error }) => reason.test(err.cause?.message ?? err.message));
  }

  const roleOf = (tenantId: string, userId: string) =>
    withTenantTx(tenantId, async (tx) => {
      const [m] = await tx.select().from(memberships).where(and(eq(memberships.tenantId, tenantId), eq(memberships.userId, userId)));
      return m?.role;
    });

  test('leaving removes the membership and the grants, and they are no longer a member', async () => {
    const w = await demoWorld({ demo: false });
    const visitor = await signUp(app);
    await withTenantTx(w.tenant.id, (tx) => tx.insert(memberships).values({ tenantId: w.tenant.id, userId: visitor.userId, role: 'member' }));
    const engineering = await withTenantTx(w.tenant.id, (tx) => tx.select().from(spaces).where(eq(spaces.slug, 'engineering')));
    await withTenantTx(w.tenant.id, (tx) =>
      tx.insert(spaceGrants).values({ tenantId: w.tenant.id, spaceId: engineering[0].id, principalType: 'user', principalId: visitor.userId, role: 'editor' })
    );
    assert.deepEqual(await grantsOf(w.tenant.id, visitor.userId), { engineering: 'editor' });

    const left = await app.inject({ method: 'DELETE', url: '/api/v1/members/me', headers: asUser(visitor, w.tenant.id) });
    assert.equal(left.statusCode, 204, left.body);
    assert.equal(await roleOf(w.tenant.id, visitor.userId), undefined);
    assert.deepEqual(await grantsOf(w.tenant.id, visitor.userId), {});

    const me = (await app.inject({ method: 'GET', url: '/api/v1/me', headers: asUser(visitor) })).json();
    assert.deepEqual(me.memberships, []);
    const again = await app.inject({ method: 'DELETE', url: '/api/v1/members/me', headers: asUser(visitor, w.tenant.id) });
    assert.equal(again.statusCode, 404, again.body);
  });

  test('the last owner cannot leave', async () => {
    const w = await demoWorld({ demo: false });
    const res = await app.inject({ method: 'DELETE', url: '/api/v1/members/me', headers: w.headers });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().error, 'last_owner');
  });

  describe('demo content for an empty workspace', () => {
    test('an admin of an empty workspace can seed; a member cannot ask', async () => {
      const w = await bootstrapTenant(app, { name: 'Blank', slug: 'blank' });
      const status = await app.inject({ method: 'GET', url: '/api/v1/demo-seed', headers: w.headers });
      assert.equal(status.statusCode, 200, status.body);
      assert.deepEqual(status.json(), { state: 'idle', canSeed: true, canReset: false, purgeOnDelete: false });

      const member = await signUp(app);
      await withTenantTx(w.tenant.id, (tx) => tx.insert(memberships).values({ tenantId: w.tenant.id, userId: member.userId, role: 'member' }));
      const denied = await app.inject({ method: 'GET', url: '/api/v1/demo-seed', headers: asUser(member, w.tenant.id) });
      assert.equal(denied.statusCode, 403, denied.body);
    });

    test('a workspace with a space of its own is refused', async () => {
      const w = await bootstrapTenant(app, { name: 'Used', slug: 'used' });
      const made = await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Docs', slug: 'docs' } });
      assert.equal(made.statusCode, 201, made.body);

      const status = await app.inject({ method: 'GET', url: '/api/v1/demo-seed', headers: w.headers });
      assert.equal(status.json().canSeed, false);
      const start = await app.inject({ method: 'POST', url: '/api/v1/demo-seed', headers: w.headers });
      assert.equal(start.statusCode, 409, start.body);
      assert.equal(start.json().error, 'workspace_not_empty');
    });

    test('only a workspace the demo went into can be reset', async () => {
      const w = await bootstrapTenant(app, { name: 'Real', slug: 'real' });
      const res = await app.inject({ method: 'POST', url: '/api/v1/demo-seed/reset', headers: w.headers });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().error, 'not_demo_workspace');
      await assert.rejects(withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${w.tenant.id}::uuid)`)));
    });

    test('a reset empties the workspace but keeps its members and Inbox, and removes the demo colleagues', async () => {
      const w = await demoWorld();
      const other = await bootstrapTenant(app, { name: 'Elsewhere', slug: 'elsewhere' });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Docs', slug: 'docs' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Plan', slug: 'plan', markdown: 'Text.' } });
      assert.equal(page.statusCode, 201, page.body);
      // The page came with the demo.
      await withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ demo: true }));
      const visitor = await signUp(app);
      const [mei] = await getDb().insert(users).values({ email: 'mei-x1@demo.example', name: 'Mei', passwordHash: '!' }).returning();
      await withTenantTx(w.tenant.id, (tx) =>
        tx.insert(memberships).values([
          { tenantId: w.tenant.id, userId: visitor.userId, role: 'member' },
          { tenantId: w.tenant.id, userId: mei.id, role: 'member' },
        ])
      );

      // Not from another workspace's context.
      await assert.rejects(withTenantTx(other.tenant.id, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${w.tenant.id}::uuid)`)));
      await withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${w.tenant.id}::uuid)`));

      const left = await withTenantTx(w.tenant.id, async (tx) => ({
        spaces: (await tx.select().from(spaces)).map((s) => s.kind),
        pages: (await tx.select().from(pages)).length,
        members: (await tx.select().from(memberships)).map((m) => m.userId).sort(),
        demo: (await tx.select().from(tenants))[0].demoSeededAt !== null,
      }));
      assert.deepEqual(left, { spaces: ['inbox'], pages: 0, members: [w.owner.userId, visitor.userId].sort(), demo: true });
      assert.equal((await getDb().select().from(users).where(eq(users.id, mei.id))).length, 0);
      assert.equal((await getDb().select().from(sessions).where(eq(sessions.userId, mei.id))).length, 0);
      const elsewhere = await withTenantTx(other.tenant.id, (tx) => tx.select().from(spaces));
      assert.equal(elsewhere.length, 1);

      const status = (await app.inject({ method: 'GET', url: '/api/v1/demo-seed', headers: w.headers })).json();
      assert.deepEqual(status, { state: 'idle', canSeed: true, canReset: true, purgeOnDelete: true });
    });
    test('a reset keeps the plan limits, the credits used and bought, the billing state and the audit log', async () => {
      const w = await demoWorld();
      const t = w.tenant.id;
      const period = '2026-12-01';
      await withTenantTx(t, async (tx) => {
        await tx.insert(tenantLimits).values({ tenantId: t, seats: 3, storageBytes: 1000, creditsPerMonth: 50 });
        await tx.insert(tenantUsage).values({ tenantId: t, period, creditsUsedMilli: 49_000, creditsTopup: 20 });
        await tx.insert(usageEvents).values({ tenantId: t, period, kind: 'ask', model: 'm', inputTokens: 1, outputTokens: 1, millicredits: 49_000 });
        await tx.insert(creditTopups).values({ tenantId: t, period, credits: 20, idempotencyKey: 'k1' });
        await tx.insert(tenantBilling).values({ tenantId: t, state: 'past_due' });
      });
      const kept = () =>
        withTenantTx(t, async (tx) => ({
          seats: (await tx.select().from(tenantLimits)).map((r) => r.seats),
          used: (await tx.select().from(tenantUsage)).map((r) => r.creditsUsedMilli),
          events: (await tx.select().from(usageEvents)).length,
          topups: (await tx.select().from(creditTopups)).length,
          billing: (await tx.select().from(tenantBilling)).map((r) => r.state),
          audit: (await tx.select().from(auditEvents)).length,
        }));
      const before = await kept();
      assert.ok(before.audit > 0);

      await withTenantTx(t, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${t}::uuid)`));

      assert.deepEqual(await kept(), before);
      assert.deepEqual(before, { seats: [3], used: [49_000], events: 1, topups: 1, billing: ['past_due'], audit: before.audit });
    });

    test('the demo goes into a workspace with three seats: its colleagues take none', async () => {
      const w = await bootstrapTenant(app, { name: 'Small Co', slug: 'small-co' });
      await withTenantTx(w.tenant.id, (tx) => tx.insert(tenantLimits).values({ tenantId: w.tenant.id, seats: 3 }));
      const start = await app.inject({ method: 'POST', url: '/api/v1/demo-seed', headers: w.headers });
      assert.ok(start.statusCode < 300, start.body);
      const colleagues = () =>
        withTenantTx(w.tenant.id, (tx) =>
          tx.select().from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(sql`${users.email} LIKE '%@demo.example'`)
        );
      let status: { state: string; error?: string } = { state: 'running' };
      for (let i = 0; i < 400 && (await colleagues()).length < 3; i++) {
        status = await statusOf(w);
        if (status.state === 'failed') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal((await colleagues()).length, 3, status.error);
    });
  });

  const statusOf = async (w: { headers: Record<string, string> }) =>
    (await app.inject({ method: 'GET', url: '/api/v1/demo-seed', headers: w.headers })).json();

  /** Puts the workspace on a paid plan: one other than the default (Free) plan. */
  async function onPaidPlan(tenantId: string) {
    await getDb().insert(tenantDefaults).values({ plan: 'free' });
    await withTenantTx(tenantId, (tx) => tx.update(tenants).set({ plan: 'team' }).where(eq(tenants.id, tenantId)));
  }

  /** The tenant row as delete left it (deleted, or gone), and its pages. */
  const afterDelete = (tenantId: string) =>
    withTenantTx(tenantId, async (tx) => ({
      deleted: (await tx.select().from(tenants)).map((t) => t.deletedAt !== null),
      pages: (await tx.select().from(pages)).length,
    }));

  describe('the wipe guard', () => {
    test('deleting a demo workspace with a page added since keeps it, hidden', async () => {
      const w = await demoWorld({ ago: 60_000 });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Mine', slug: 'mine' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Ours', slug: 'ours', markdown: 'Ours.' } });
      assert.equal(page.statusCode, 201, page.body);
      assert.equal((await statusOf(w)).purgeOnDelete, false);

      const res = await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: w.headers });
      assert.equal(res.statusCode, 204, res.body);
      assert.deepEqual(await afterDelete(w.tenant.id), { deleted: [true], pages: 1 });
    });

    test('deleting a demo workspace on a paid plan keeps it, hidden', async () => {
      const w = await demoWorld();
      await onPaidPlan(w.tenant.id);
      assert.equal((await statusOf(w)).purgeOnDelete, false);
      const res = await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: w.headers });
      assert.equal(res.statusCode, 204, res.body);
      assert.deepEqual(await afterDelete(w.tenant.id), { deleted: [true], pages: 0 });
    });

    test('a reset that fails while wiping leaves the marker, so the work since is still kept on delete', async () => {
      const w = await demoWorld({ demo: false });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Mine', slug: 'mine' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Ours', slug: 'ours', markdown: 'Ours.' } });
      assert.equal(page.statusCode, 201, page.body);
      // A demo page, edited since the demo went in: work a reset may throw away, but a delete keeps.
      await withTenantTx(w.tenant.id, async (tx) => {
        await tx.update(documents).set({ demo: true });
        await tx.update(tenants).set({ demoSeededAt: new Date(Date.now() - 60_000) }).where(eq(tenants.id, w.tenant.id));
      });
      const snap = await app.inject({ method: 'POST', url: `/api/v1/pages/${page.json().id}/snapshot`, headers: w.headers, payload: {} });
      assert.ok(snap.statusCode < 300, snap.body);
      assert.equal((await statusOf(w)).purgeOnDelete, false);
      const markerOf = async () => (await withTenantTx(w.tenant.id, (tx) => tx.select().from(tenants)))[0].demoSeededAt;
      const before = await markerOf();
      // The test database runs as the app role; replacing a function needs its owner (packages/db/src/testing.ts).
      const asOwner = async (stmt: ReturnType<typeof sql>) => {
        await getDb().execute(sql`RESET ROLE`);
        try {
          await getDb().execute(stmt);
        } finally {
          await getDb().execute(sql`SET ROLE kinote_app`);
        }
      };
      await asOwner(sql`CREATE OR REPLACE FUNCTION public.reset_demo_workspace(p_tenant uuid) RETURNS void
        LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'canceling statement due to statement timeout'; END; $$`);
      try {
        const res = await app.inject({ method: 'POST', url: '/api/v1/demo-seed/reset', headers: w.headers });
        assert.ok(res.statusCode < 300, res.body);
        for (let i = 0; i < 100 && (await statusOf(w)).state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
      } finally {
        await asOwner(sql`CREATE OR REPLACE FUNCTION public.reset_demo_workspace(p_tenant uuid) RETURNS void
          LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
          AS $$ SELECT public.wipe_demo_workspace(p_tenant, false) $$`);
      }
      const status = await statusOf(w);
      assert.equal(status.state, 'failed');
      assert.equal(status.purgeOnDelete, false);
      assert.deepEqual(await markerOf(), before);
    });

    test('reset is refused while a page added since the demo is live; once it is deleted, reset may go', async () => {
      const w = await demoWorld({ ago: 60_000 });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Handbook', slug: 'handbook' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Real page after seeding', slug: 'real', markdown: 'Mine.' } });
      assert.equal(page.statusCode, 201, page.body);

      const status = await statusOf(w);
      assert.equal(status.canReset, false);
      assert.equal(status.resetRefusal, 'demo_reset_own_pages');
      const res = await app.inject({ method: 'POST', url: '/api/v1/demo-seed/reset', headers: w.headers });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().error, 'demo_reset_own_pages');
      await refused(withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${w.tenant.id}::uuid)`)), /pages of its own/);
      assert.equal((await withTenantTx(w.tenant.id, (tx) => tx.select().from(pages))).length, 1);

      await withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ archivedAt: new Date() }));
      const later = await statusOf(w);
      assert.equal(later.canReset, true);
      assert.equal(later.resetRefusal, undefined);
    });

    test('a page someone wrote while the demo was going in is theirs, not the demo\'s', async () => {
      const w = await demoWorld({ ago: 60_000 });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Handbook', slug: 'handbook' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Real page', slug: 'real', markdown: 'Mine.' } });
      assert.equal(page.statusCode, 201, page.body);
      // The run ends after the page was written, and marks the workspace then.
      await withTenantTx(w.tenant.id, (tx) => tx.update(tenants).set({ demoSeededAt: new Date(Date.now() + 1_000) }).where(eq(tenants.id, w.tenant.id)));

      const status = await statusOf(w);
      assert.equal(status.resetRefusal, 'demo_reset_own_pages');
      assert.equal(status.purgeOnDelete, false);
      await refused(withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${w.tenant.id}::uuid)`)), /pages of its own/);
      await refused(withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT purge_demo_workspace(${w.tenant.id}::uuid)`)), /content of its own/);
    });

    test('edits to the demo\'s own pages do not stop a reset (but do stop a purge)', async () => {
      const w = await demoWorld({ demo: false });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Handbook', slug: 'handbook' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Onboarding', slug: 'onboarding', markdown: 'Demo text.' } });
      assert.equal(page.statusCode, 201, page.body);
      // The page came with the demo; its latest version is an edit made since.
      await withTenantTx(w.tenant.id, async (tx) => {
        await tx.update(documents).set({ demo: true });
        await tx.update(tenants).set({ demoSeededAt: new Date(Date.now() - 60_000) }).where(eq(tenants.id, w.tenant.id));
      });
      const snap = await app.inject({ method: 'POST', url: `/api/v1/pages/${page.json().id}/snapshot`, headers: w.headers, payload: {} });
      assert.ok(snap.statusCode < 300, snap.body);
      const status = await statusOf(w);
      assert.equal(status.canReset, true);
      assert.equal(status.purgeOnDelete, false);
      await withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT reset_demo_workspace(${w.tenant.id}::uuid)`));
      assert.equal((await withTenantTx(w.tenant.id, (tx) => tx.select().from(pages))).length, 0);
    });

    test('a demo workspace on a paid plan cannot be reset', async () => {
      const w = await demoWorld();
      await onPaidPlan(w.tenant.id);
      assert.equal((await statusOf(w)).canReset, false);
      assert.equal((await statusOf(w)).resetRefusal, 'demo_reset_paid_plan');
      const res = await app.inject({ method: 'POST', url: '/api/v1/demo-seed/reset', headers: w.headers });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().error, 'demo_reset_paid_plan');
      assert.equal((await withTenantTx(w.tenant.id, (tx) => tx.select().from(spaces))).length, 3);
    });

    test('purge refuses a demo workspace with a page added since the demo went in', async () => {
      const w = await demoWorld({ ago: 60_000 });
      const docs = (await app.inject({ method: 'POST', url: '/api/v1/spaces', headers: w.headers, payload: { name: 'Mine', slug: 'mine' } })).json();
      const page = await app.inject({ method: 'POST', url: '/api/v1/pages', headers: w.headers, payload: { space_id: docs.id, title: 'Ours', slug: 'ours', markdown: 'Ours.' } });
      assert.equal(page.statusCode, 201, page.body);
      await refused(withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT purge_demo_workspace(${w.tenant.id}::uuid)`)), /content of its own/);
      assert.equal((await withTenantTx(w.tenant.id, (tx) => tx.select().from(pages))).length, 1);
    });

    test('reset and purge refuse a demo workspace on a paid plan', async () => {
      const w = await demoWorld();
      await onPaidPlan(w.tenant.id);
      for (const fn of ['reset_demo_workspace', 'purge_demo_workspace']) {
        await refused(withTenantTx(w.tenant.id, (tx) => tx.execute(sql`SELECT ${sql.raw(fn)}(${w.tenant.id}::uuid)`)), /paid plan/);
      }
      assert.equal((await withTenantTx(w.tenant.id, (tx) => tx.select().from(spaces))).length, 3);
    });
  });

  describe('deleting a workspace', () => {
    test('only an owner can', async () => {
      const w = await bootstrapTenant(app, { name: 'Keep', slug: 'keep' });
      const admin = await signUp(app);
      await withTenantTx(w.tenant.id, (tx) => tx.insert(memberships).values({ tenantId: w.tenant.id, userId: admin.userId, role: 'admin' }));
      const res = await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: asUser(admin, w.tenant.id) });
      assert.equal(res.statusCode, 403, res.body);
    });

    test('an ordinary workspace is hidden from everyone, keeps its data, and frees its slug', async () => {
      const w = await demoWorld({ demo: false });
      const member = await signUp(app);
      await withTenantTx(w.tenant.id, (tx) => tx.insert(memberships).values({ tenantId: w.tenant.id, userId: member.userId, role: 'member' }));

      const res = await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: w.headers });
      assert.equal(res.statusCode, 204, res.body);

      for (const who of [w.owner, member]) {
        const me = (await app.inject({ method: 'GET', url: '/api/v1/me', headers: asUser(who) })).json();
        assert.deepEqual(me.memberships, []);
        const spacesRes = await app.inject({ method: 'GET', url: '/api/v1/spaces', headers: asUser(who, w.tenant.id) });
        assert.equal(spacesRes.statusCode, 404, spacesRes.body);
      }
      const kept = await withTenantTx(w.tenant.id, async (tx) => ({
        tenant: (await tx.select().from(tenants))[0],
        spaces: (await tx.select().from(spaces)).length,
        audit: (await tx.select().from(auditEvents)).map((e) => e.type),
      }));
      assert.ok(kept.tenant.deletedAt);
      assert.equal(kept.tenant.slug, `deleted-${w.tenant.id}`);
      assert.equal(kept.spaces, 3);
      assert.ok(kept.audit.includes('tenant.deleted'));

      const again = await app.inject({
        method: 'POST',
        url: '/api/v1/tenants',
        headers: asUser(w.owner),
        payload: { name: 'Northwind Studio', slug: 'northwind' },
      });
      assert.equal(again.statusCode, 201, again.body);
    });

    test('a demo workspace is purged: every row of it and its demo colleagues', async () => {
      const w = await demoWorld();
      const other = await bootstrapTenant(app, { name: 'Elsewhere', slug: 'elsewhere' });
      const [mei] = await getDb().insert(users).values({ email: 'mei-x2@demo.example', name: 'Mei', passwordHash: '!' }).returning();
      await withTenantTx(w.tenant.id, (tx) => tx.insert(memberships).values({ tenantId: w.tenant.id, userId: mei.id, role: 'member' }));
      assert.equal((await statusOf(w)).purgeOnDelete, true);

      const res = await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: w.headers });
      assert.equal(res.statusCode, 204, res.body);

      const left = await withTenantTx(w.tenant.id, async (tx) => ({
        tenants: (await tx.select().from(tenants)).length,
        spaces: (await tx.select().from(spaces)).length,
        members: (await tx.select().from(memberships)).length,
        audit: (await tx.select().from(auditEvents)).length,
      }));
      assert.deepEqual(left, { tenants: 0, spaces: 0, members: 0, audit: 0 });
      assert.equal((await getDb().select().from(users).where(eq(users.id, mei.id))).length, 0);
      assert.equal((await getDb().select().from(users).where(eq(users.id, w.owner.userId))).length, 1);
      assert.equal((await withTenantTx(other.tenant.id, (tx) => tx.select().from(spaces))).length, 1);
      const me = (await app.inject({ method: 'GET', url: '/api/v1/me', headers: asUser(w.owner) })).json();
      assert.deepEqual(me.memberships, []);
    });
  });
});
