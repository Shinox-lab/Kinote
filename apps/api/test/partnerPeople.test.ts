// The people a partner lets into its client's workspace: the one-time link, what they can reach, and how it ends.
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { FakeExtractor, countSeats } from '@kinote/core';
import { getDb, memberships, partnerEvents, partnerPeople, partnerSignInLinks, periodOf, sessions, tenantLimits, tenantUsage, users, withTenantTx } from '@kinote/db';
import type { PartnerAccount } from '@kinote/contracts';
import { ALLOWED_ROUTES } from '../src/auth/partnerPeople.js';
import { InMemoryObjectStorage } from '@kinote/shared';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { bootstrapTenant, buildTestApp, useTestDb } from './support/testkit.js';
import { uploadRequest } from './support/multipart.js';
import { makePartner, partnerClient, PUBLIC_URL, signInPerson, spa, useLink } from './support/partnerkit.js';

const ID = spa().external_id;

describe("a partner's sign-in links", () => {
  let app: ReturnType<typeof buildTestApp>;
  let storage: InMemoryObjectStorage;
  let api: ReturnType<typeof partnerClient>;
  let a: PartnerAccount;
  let revoked: Array<{ tenantId: string; userId?: string }>;
  useTestDb();
  beforeEach(async () => {
    revoked = [];
    storage = new InMemoryObjectStorage();
    app = buildTestApp({
      publicUrl: PUBLIC_URL,
      storage,
      billingUrl: 'https://billing.example/upgrade',
      collab: { revoke: async (t: { tenantId: string; userId?: string }) => void revoked.push(t) } as never,
    });
    api = partnerClient(app, (await makePartner()).token);
    a = (await api.open(spa())).json();
  });
  const get = (url: string, headers: Record<string, string>) => app.inject({ url, headers });

  it('gives a link that signs one person in, once', async () => {
    const res = await api.link(ID);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { url, expires_at } = res.json();
    // After the #, a browser never sends it: it is in no server's log.
    expect(url).toMatch(/^https:\/\/wiki\.example\/partner-sign-in#lwsil_[\w-]{43}$/);
    const left = Date.parse(expires_at) - Date.now();
    expect(left).toBeGreaterThan(50_000);
    expect(left).toBeLessThanOrEqual(60_000);
    const [stored] = await getDb().select().from(partnerSignInLinks);
    expect(JSON.stringify(stored)).not.toContain(url.split('#')[1]);

    const first = await useLink(app, url);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ user: { name: 'Ada' }, joined: { tenant: { id: a.account_id, name: 'Test Spa' }, role: 'member' } });
    expect((await useLink(app, url)).json().error).toBe('link_invalid');
  });

  it('two uses at the same moment sign in once', async () => {
    const { url } = (await api.link(ID)).json();
    const both = await Promise.all([useLink(app, url), useLink(app, url)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 404]);
  });

  it('refuses an old link and a made-up one', async () => {
    const { url } = (await api.link(ID)).json();
    await getDb().update(partnerSignInLinks).set({ expiresAt: new Date(Date.now() - 1) });
    for (const u of [url, `${PUBLIC_URL}/x#lwsil_${'a'.repeat(43)}`, `${PUBLIC_URL}/x#nonsense`]) {
      const res = await useLink(app, u);
      expect([res.statusCode, res.json().error]).toEqual([404, 'link_invalid']);
    }
  });

  it('the same person comes back as themselves, and a new name follows', async () => {
    const one = await signInPerson(app, api, ID);
    const again = await signInPerson(app, api, ID, 'p-1', 'Ada Lim');
    expect(again.userId).toBe(one.userId);
    expect((await get('/api/v1/me', again.headers)).json().user.name).toBe('Ada Lim');
    const other = await signInPerson(app, api, ID, 'p-2', 'Ben');
    expect(other.userId).not.toBe(one.userId);
    expect((await api.people(ID)).json().people.map((p: { person_ref: string }) => p.person_ref)).toEqual(['p-1', 'p-2']);
  });

  it("never touches an account someone has, or another client's person with the same reference", async () => {
    for (const person_ref of ['ada@example.com', '', 'a b', 'x/y', 'x'.repeat(101)]) {
      const res = await api.link(ID, { person_ref, name: 'Ada' });
      expect([res.statusCode, res.json().error], person_ref).toEqual([400, 'validation_failed']);
    }
    const elsewhere = randomUUID();
    await api.open(spa({ external_id: elsewhere }));
    const here = await signInPerson(app, api, ID);
    const there = await signInPerson(app, api, elsewhere);
    expect(there.userId).not.toBe(here.userId);
    expect((await get('/api/v1/me', here.headers)).json().memberships.map((m: { tenant: { id: string } }) => m.tenant.id)).toEqual([a.account_id]);
    expect((await get('/api/v1/spaces', { ...here.headers, 'x-tenant-id': there.headers['x-tenant-id'] })).statusCode).toBe(404);
    // Another partner cannot see or name this account.
    const stranger = partnerClient(app, (await makePartner('rival')).token);
    for (const res of [await stranger.link(ID), await stranger.people(ID), await stranger.remove(ID, 'p-1')]) expect(res.json().error).toBe('not_found');
  });

  it('they edit and upload in the client space, only read the website, and have no Inbox', async () => {
    const p = await signInPerson(app, api, ID);
    const list = (await get('/api/v1/spaces', p.headers)).json();
    expect(list.map((s: { name: string; myRole: string }) => [s.name, s.myRole]).sort()).toEqual([['Internal', 'editor'], [a.space.name, 'editor'], [a.website_space.name, 'viewer']].sort());
    const write = (space_id: string, parent_id: string) =>
      app.inject({ method: 'POST', url: '/api/v1/pages', headers: p.headers, payload: { space_id, parent_id, title: 'Mine', slug: 'mine', markdown: 'Hello' } });
    expect((await write(a.space.id, a.folders.topics)).statusCode).toBe(201);
    expect((await write(a.website_space.id, a.folders.website)).statusCode).toBe(403);
    expect((await get(`/api/v1/pages/${a.folders.website}?meta=1`, p.headers)).statusCode).toBe(200);
    const file = await app.inject(uploadRequest('/api/v1/files', p.headers, { name: 'menu.txt', data: 'Facial 100' }, { space_id: a.space.id, parent_id: a.folders.treatments }));
    expect(file.statusCode, file.body).toBe(201);
    const picture = await app.inject(uploadRequest('/api/v1/files', p.headers, { name: 'room.pdf', data: '%PDF-1.7\nFAKE-EXTRACT\nx' }, { space_id: a.space.id, parent_id: a.folders.treatments }));
    await runPendingJobsForTenant(a.account_id, { storage, extractor: new FakeExtractor() });
    const small = await get(`/api/v1/versions/${picture.json().version.id}/thumbnail?size=320`, p.headers);
    expect([small.statusCode, small.headers['content-type']]).toEqual([200, 'image/webp']);
  });

  it('every other address is refused: people, keys, plan, exports, new workspaces, connections', async () => {
    const p = await signInPerson(app, api, ID);
    const routes: Array<[string, string]> = [];
    for (const line of routeLines) routes.push(line);
    const refused = routes.filter(([method, url]) => !ALLOWED_ROUTES.has(`${method} ${url}`));
    for (const must of ['GET /api/v1/usage', 'GET /api/v1/members', 'POST /api/v1/tenants', 'POST /api/v1/agents', 'POST /api/v1/agents/:id/tokens', 'POST /api/v1/exports', 'POST /api/v1/oauth/authorize', 'POST /api/v1/invitations/accept', 'DELETE /api/v1/members/me', 'POST /api/v1/spaces', 'POST /api/v1/captures'])
      expect(refused.map((r) => r.join(' ')), must).toContain(must);
    for (const [method, url] of refused) {
      const res = await app.inject({ method: method as 'GET', url: url.replace(/:\w+/g, randomUUID()), headers: p.headers });
      expect([res.statusCode, res.json().error], `${method} ${url}`).toEqual([403, 'forbidden']);
    }
    // And the list names only addresses that exist.
    const known = new Set(routes.map((r) => r.join(' ')));
    expect([...ALLOWED_ROUTES].filter((r) => !known.has(r))).toEqual([]);
  });

  it('is told apart in /me, takes no seat, and learns no upgrade address', async () => {
    const p = await signInPerson(app, api, ID);
    expect((await get('/api/v1/me', p.headers)).json().partnerSignIn).toBe(true);
    const { owner } = await bootstrapTenant(app, { name: 'Other', slug: 'other-co' });
    expect((await get('/api/v1/me', { authorization: `Bearer ${owner.token}` })).json().partnerSignIn).toBe(false);
    expect(await withTenantTx(a.account_id, (tx) => countSeats(tx, a.account_id, new Date()))).toBe(0);
  });

  it('a session lasts 12 hours, however much it is used', async () => {
    const p = await signInPerson(app, api, ID);
    const [s] = await getDb().select().from(sessions).where(eq(sessions.userId, p.userId));
    expect(Math.abs(s!.expiresAt.getTime() - Date.now() - 12 * 3_600_000)).toBeLessThan(60_000);
    await get('/api/v1/me', p.headers);
    const [after] = await getDb().select().from(sessions).where(eq(sessions.userId, p.userId));
    expect(after!.expiresAt).toEqual(s!.expiresAt);
  });

  it('removing a person ends their session, editors and unused links; a new link brings them back', async () => {
    const p = await signInPerson(app, api, ID);
    const other = await signInPerson(app, api, ID, 'p-2', 'Ben');
    const unused = (await api.link(ID)).json().url;
    const res = await api.remove(ID, 'p-1');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().people.map((x: { person_ref: string }) => x.person_ref)).toEqual(['p-2']);
    expect((await get('/api/v1/spaces', p.headers)).statusCode).toBe(401);
    expect((await get('/api/v1/spaces', other.headers)).statusCode).toBe(200);
    expect(revoked).toEqual([{ tenantId: a.account_id, userId: p.userId }]);
    expect((await useLink(app, unused)).json().error).toBe('link_invalid');
    expect(await withTenantTx(a.account_id, (tx) => tx.select().from(memberships).where(eq(memberships.userId, p.userId)))).toEqual([]);
    expect((await api.remove(ID, 'p-1')).statusCode).toBe(200);
    expect((await api.remove(ID, 'never')).json().error).toBe('not_found');
    expect((await signInPerson(app, api, ID)).userId).toBe(p.userId);
  });

  it('suspending ends every session and refuses links until resumed; closing does so for good', async () => {
    const p = await signInPerson(app, api, ID);
    const unused = (await api.link(ID)).json().url;
    await api.suspend(ID);
    expect((await get('/api/v1/spaces', p.headers)).statusCode).toBe(401);
    expect(revoked).toEqual([{ tenantId: a.account_id }]);
    expect((await useLink(app, unused)).json().error).toBe('link_invalid');
    const refused = await api.link(ID);
    expect([refused.statusCode, refused.json().error]).toEqual([423, 'suspended']);
    await api.resume(ID);
    const back = await signInPerson(app, api, ID);
    expect((await get('/api/v1/spaces', back.headers)).statusCode).toBe(200);

    await api.close(ID);
    expect((await get('/api/v1/spaces', back.headers)).statusCode).toBe(401);
    const closed = await api.link(ID);
    expect([closed.statusCode, closed.json().error]).toEqual([409, 'account_closed']);
  });

  it('lets in 20 people at most, counting only those who still have access', async () => {
    for (let i = 0; i < 20; i++) expect((await api.link(ID, { person_ref: `p-${i}`, name: 'P' })).statusCode).toBe(201);
    expect((await api.link(ID, { person_ref: 'p-20', name: 'P' })).json().error).toBe('limit_reached');
    expect((await api.link(ID, { person_ref: 'p-3', name: 'P' })).statusCode).toBe(201);
    await api.remove(ID, 'p-0');
    expect((await api.link(ID, { person_ref: 'p-20', name: 'P' })).statusCode).toBe(201);
    expect((await api.link(ID, { person_ref: 'p-0', name: 'P' })).json().error).toBe('limit_reached');
  });

  it('logs each call without the link, and clears links that are over', async () => {
    const { url } = (await api.link(ID)).json();
    await getDb().update(partnerSignInLinks).set({ expiresAt: new Date(Date.now() - 1) });
    await api.link(ID);
    expect(await getDb().select().from(partnerSignInLinks)).toHaveLength(1);
    await api.people(ID);
    await api.remove(ID, 'p-1');
    const events = await getDb().select().from(partnerEvents);
    expect(events.map((e) => e.action).filter((x) => /^(account|person)/.test(x))).toEqual(['account.open', 'person.link', 'person.link', 'person.list', 'person.remove']);
    expect(JSON.stringify(events)).not.toContain(url.split('#')[1]);
  });

  it('sees the client\'s people to mention, not the login that owns the workspace', async () => {
    const p = await signInPerson(app, api, ID);
    await signInPerson(app, api, ID, 'p-2', 'Ben');
    const res = await app.inject({ url: `/api/v1/mentionable?page_id=${a.folders.topics}&q=`, headers: p.headers });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().map((m: { name: string }) => m.name)).toEqual(['Ada', 'Ben']);
  });

  it('is told that the AI credits are used up, without where to buy more', async () => {
    const p = await signInPerson(app, api, ID);
    await withTenantTx(a.account_id, async (tx) => {
      await tx.insert(tenantLimits).values({ tenantId: a.account_id, creditsPerMonth: 10 }).onConflictDoUpdate({ target: tenantLimits.tenantId, set: { creditsPerMonth: 10 } });
      const used = { creditsUsedMilli: 11_000 };
      await tx.insert(tenantUsage).values({ tenantId: a.account_id, period: periodOf(1, new Date()).key, ...used }).onConflictDoUpdate({ target: [tenantUsage.tenantId, tenantUsage.period], set: used });
    });
    const res = await app.inject({ method: 'POST', url: '/api/v1/ask', headers: p.headers, payload: { question: 'where do I park?' } });
    expect(res.statusCode, res.body).toBe(429);
    expect(res.json().error).toBe('credits_exhausted');
    expect(res.body).not.toContain('billing.example');
  });

  it('their made-up login has no password and an address nobody can use', async () => {
    const p = await signInPerson(app, api, ID);
    const [u] = await getDb().select().from(users).where(eq(users.id, p.userId));
    expect(u!.passwordHash).toBe('!');
    expect(u!.email).toMatch(/^person-[0-9a-f-]{36}@partners\.invalid$/);
    expect(await getDb().select().from(partnerPeople)).toHaveLength(1);
    const reset = await app.inject({ method: 'POST', url: '/api/v1/auth/sign-in', payload: { email: u!.email, password: '!' } });
    expect(reset.statusCode).toBe(401);
  });

  /** Every address a signed-in person could call, as the server registered it. */
  let routeLines: Array<[string, string]> = [];
  beforeEach(async () => {
    await app.ready();
    routeLines = signedInRoutes(app);
  });
});

/** The registered routes that take a session, from the server's own list. */
function signedInRoutes(app: ReturnType<typeof buildTestApp>): Array<[string, string]> {
  return (app as unknown as { signedInRoutes: Array<[string, string]> }).signedInRoutes;
}
