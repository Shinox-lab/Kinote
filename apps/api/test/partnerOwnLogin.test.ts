// A login of their own for someone a partner let in: who may have one, how it is set up, what it opens, how it ends.
import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { countSeats } from '@kinote/core';
import { emailTokens, getDb, partnerPeople, rowsOf, sessions, users, withTenantTx } from '@kinote/db';
import { MemoryMailer } from '@kinote/shared';
import type { PartnerAccount } from '@kinote/contracts';
import { bootstrapTenant, buildTestApp, useTestDb } from './support/testkit.js';
import { makePartner, partnerClient, PUBLIC_URL, spa, useLink } from './support/partnerkit.js';

const ID = spa().external_id;
const EMAIL = 'rosa@example.test';
const PASSWORD = 'a-long-quiet-password';

describe("a partner's person with a login of their own", () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  let mailer: MemoryMailer;
  let a: PartnerAccount;
  useTestDb();
  beforeEach(async () => {
    mailer = new MemoryMailer(PUBLIC_URL);
    app = buildTestApp({ publicUrl: PUBLIC_URL, mailer });
    api = partnerClient(app, (await makePartner()).token);
    a = (await api.open(spa())).json();
  });

  const post = (url: string, payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: `/api/v1/auth${url}`, payload, headers });
  /** Signed in by a link, as the owner unless told otherwise. */
  const enter = async (own_login: boolean | 'unsaid' = true, person_ref = 'owner') => {
    const link = await api.link(ID, { person_ref, name: 'Rosa', ...(own_login === 'unsaid' ? {} : { own_login }) });
    expect(link.statusCode, link.body).toBe(201);
    const { user, session } = (await useLink(app, link.json().url)).json();
    return { userId: user.id as string, headers: { authorization: `Bearer ${session.token}`, 'x-tenant-id': a.account_id } };
  };
  type Person = Awaited<ReturnType<typeof enter>>;
  const ask = (p: Person, email = EMAIL, password = PASSWORD) => post('/own-login', { email, password }, p.headers);
  const mailed = (to = EMAIL) => new URL(mailer.lastLink(to)!).hash.slice(1);
  const confirm = (token: string, password = PASSWORD) => post('/own-login/confirm', { token, password });
  const signIn = (email = EMAIL, password = PASSWORD) => post('/sign-in', { email, password });
  const me = async (headers: Record<string, string>) => (await app.inject({ url: '/api/v1/me', headers })).json();
  const spacesWith = (token: string) => app.inject({ url: '/api/v1/spaces', headers: { authorization: `Bearer ${token}`, 'x-tenant-id': a.account_id } });
  const people = async () => (await api.people(ID)).json().people.map((p: { person_ref: string; own_login: string }) => [p.person_ref, p.own_login]);
  /** The owner with their login set up. */
  const setUp = async () => {
    const p = await enter();
    expect((await ask(p)).statusCode).toBe(202);
    const res = await confirm(mailed());
    expect(res.statusCode, res.body).toBe(200);
    return { ...p, token: res.json().session.token as string };
  };

  it('is offered only to a person the partner says may have one', async () => {
    const staff = await enter('unsaid', 'staff');
    const owner = await enter(true);
    expect((await me(staff.headers)).ownLogin).toBeUndefined();
    expect((await me(owner.headers)).ownLogin).toBe('offered');
    expect(await people()).toEqual([['staff', 'no'], ['owner', 'allowed']]);
    expect((await ask(staff)).json().error).toBe('forbidden');
    // Someone with an ordinary Kinote account has nothing to set up here.
    const { owner: other } = await bootstrapTenant(buildTestApp(), { name: 'Other', slug: 'other-co' });
    expect((await me({ authorization: `Bearer ${other.token}` })).ownLogin).toBeUndefined();
    expect((await post('/own-login', { email: EMAIL, password: PASSWORD }, { authorization: `Bearer ${other.token}` })).json().error).toBe('forbidden');
    expect(mailer.sent).toEqual([]);
  });

  it('works once the address is confirmed with the password they chose, and opens the same person', async () => {
    const p = await enter();
    const asked = await ask(p);
    expect([asked.statusCode, asked.json()]).toEqual([202, { checkEmail: true }]);
    // Not yet: nothing about their login has changed.
    expect((await signIn()).statusCode).toBe(401);
    expect(mailer.lastLink(EMAIL)).toMatch(/^https:\/\/wiki\.example\/own-login#lwpl_[\w-]{43}$/);
    const [stored] = await getDb().select().from(partnerPeople);
    expect(JSON.stringify(stored)).not.toContain(mailed());

    const done = await confirm(mailed());
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().user).toEqual({ id: p.userId, email: EMAIL, name: 'Rosa' });
    expect((await confirm(mailed())).json().error).toBe('link_invalid');
    expect(await people()).toEqual([['owner', 'set']]);

    const direct = await signIn();
    expect(direct.statusCode, direct.body).toBe(200);
    expect(direct.json().user.id).toBe(p.userId);
    expect((await spacesWith(direct.json().session.token)).json().map((s: { name: string }) => s.name).sort()).toEqual(['Internal', 'Test Spa', 'Website']);
    // The dashboard's link goes on opening the same person.
    expect((await enter('unsaid')).userId).toBe(p.userId);
    expect(await people()).toEqual([['owner', 'set']]);
  });

  it('a mistyped address gives a stranger nothing: the emailed link needs the password', async () => {
    const p = await enter();
    await ask(p, 'stranger@example.test');
    const wrong = await confirm(mailed('stranger@example.test'), 'whatever-the-stranger-types');
    expect([wrong.statusCode, wrong.json().error]).toEqual([401, 'invalid_credentials']);
    for (let i = 0; i < 4; i++) await confirm(mailed('stranger@example.test'), 'whatever-the-stranger-types');
    expect((await confirm(mailed('stranger@example.test'), 'whatever-the-stranger-types')).json().error).toBe('rate_limited');
    // Forgot-password gives it no way in either, and the right address can still be asked for; the old link is over.
    const old = mailed('stranger@example.test');
    const before = mailer.sent.length;
    await post('/password-reset/request', { email: 'stranger@example.test' });
    expect(mailer.sent.length).toBe(before);
    await ask(p);
    expect((await confirm(old)).json().error).toBe('link_invalid');
    expect((await confirm(mailed())).statusCode).toBe(200);
  });

  it('an address with a Kinote account is not taken over, and the screen does not say so', async () => {
    const signedUp = await post('/sign-up', { email: EMAIL, name: 'Someone', password: 'their-own-long-password' });
    expect(signedUp.statusCode).toBe(202);
    const p = await enter();
    const asked = await ask(p);
    expect([asked.statusCode, asked.json()]).toEqual([202, { checkEmail: true }]);
    expect(mailer.sent.at(-1)).toMatchObject({ to: EMAIL, subject: 'This email already has a Kinote account' });
    expect(mailer.sent.at(-1)!.text).not.toContain('lwpl_');
    expect((await signIn()).statusCode).not.toBe(200);
    expect(await people()).toEqual([['owner', 'allowed']]);
  });

  it('an address taken between asking and confirming is refused, and nothing changes', async () => {
    const p = await enter();
    await ask(p);
    const token = mailed();
    await post('/sign-up', { email: EMAIL, name: 'Someone', password: 'their-own-long-password' });
    expect((await confirm(token)).json().error).toBe('email_taken');
    expect((await getDb().select().from(users).where(eq(users.id, p.userId)))[0]!.passwordHash).toBe('!');
  });

  it('refuses an old link, a weak password, a second login, and too many tries', async () => {
    const p = await enter();
    expect((await ask(p, EMAIL, 'password123')).statusCode).toBe(400);
    expect((await ask(p, 'not-an-address')).statusCode).toBe(400);
    await ask(p);
    await getDb().update(partnerPeople).set({ pendingExpiresAt: new Date(Date.now() - 1) });
    expect((await confirm(mailed())).json().error).toBe('link_invalid');
    await ask(p);
    expect((await confirm(mailed())).statusCode).toBe(200);
    expect((await ask(p, 'second@example.test')).json().error).toBe('forbidden');
    const q = await enter(true, 'owner-2');
    const tries = [];
    for (let i = 0; i < 6; i++) tries.push((await ask(q, `try-${i}@example.test`)).statusCode);
    expect(tries.at(0)).toBe(202);
    expect(tries.at(-1)).toBe(429);
  });

  it('opens no more than the link did: no plan, members, keys or new workspace, and it takes no seat', async () => {
    const { token } = await setUp();
    const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': a.account_id };
    expect(await me(headers)).toMatchObject({ partnerSignIn: true, ownLogin: 'set' });
    for (const [method, url] of [['GET', '/api/v1/usage'], ['GET', '/api/v1/members'], ['POST', '/api/v1/tenants'], ['POST', '/api/v1/spaces'], ['POST', '/api/v1/agents'], ['POST', '/api/v1/invitations/accept']] as const) {
      expect((await app.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) })).json().error, url).toBe('forbidden');
    }
    expect(await withTenantTx(a.account_id, (tx) => countSeats(tx, a.account_id, new Date()))).toBe(0);
    // Nor in the control plane's listing, which counts for itself.
    const [listed] = rowsOf<{ seats: number; owner_email: string | null }>(await getDb().execute(sql`SELECT seats, owner_email FROM cp_list_tenants(NULL, 10) WHERE id = ${a.account_id}::uuid`));
    expect(listed).toEqual({ seats: 0, owner_email: null });
  });

  it('lasts as any Kinote sign-in, and the password can be changed and forgotten', async () => {
    const { token, userId } = await setUp();
    const own = (await getDb().select().from(sessions).where(eq(sessions.userId, userId))).filter((s) => s.renews);
    expect(own).toHaveLength(1);
    expect(own[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(13 * 24 * 3600_000);
    const changed = await post('/password', { current_password: PASSWORD, new_password: 'another-quiet-password' }, { authorization: `Bearer ${token}` });
    expect(changed.statusCode, changed.body).toBe(204);
    expect((await signIn()).statusCode).toBe(401);
    expect((await post('/password-reset/request', { email: EMAIL })).statusCode).toBe(202);
    const reset = await post('/password-reset/confirm', { token: mailer.lastLink(EMAIL)!.split('/').at(-1)!, password: 'a-third-quiet-password' });
    expect(reset.statusCode, reset.body).toBe(200);
    expect((await signIn(EMAIL, 'a-third-quiet-password')).statusCode).toBe(200);
  });

  it.each(['removed', 'no longer allowed'])('a person %s loses it at once, with every way back, and the address is free again', async (how) => {
    const { token, userId } = await setUp();
    await post('/password-reset/request', { email: EMAIL });
    const reset = mailer.lastLink(EMAIL)!.split('/').at(-1)!;
    if (how === 'removed') expect((await api.remove(ID, 'owner')).statusCode).toBe(200);
    else await enter(false);

    expect((await spacesWith(token)).statusCode).toBe(401);
    expect((await signIn()).json().error).toBe('invalid_credentials');
    expect((await post('/password-reset/confirm', { token: reset, password: 'a-third-quiet-password' })).json().error).toBe('link_invalid');
    expect(await getDb().select().from(emailTokens).where(eq(emailTokens.userId, userId))).toEqual([]);
    const [user] = await getDb().select().from(users).where(eq(users.id, userId));
    expect(user).toMatchObject({ passwordHash: '!', emailVerifiedAt: null });
    expect(user!.email).toMatch(/^person-.*@partners\.invalid$/);
    expect((await post('/sign-up', { email: EMAIL, name: 'Rosa', password: PASSWORD })).statusCode).toBe(202);
    expect(mailer.sent.at(-1)!.subject).toBe('Confirm your email for Kinote');
    // Let in again by a link, they are themselves, without the old login.
    const back = await enter('unsaid');
    expect(back.userId).toBe(userId);
    expect(await people()).toEqual([['owner', 'no']]);
  });

  it('a password change under way when they are removed gives nothing back', async () => {
    const { token, userId } = await setUp();
    const change = post('/password', { current_password: PASSWORD, new_password: 'another-quiet-password' }, { authorization: `Bearer ${token}` });
    // Past its session check, and still hashing.
    await new Promise((done) => setTimeout(done, 15));
    await api.remove(ID, 'owner');
    expect((await change).json().error).toBe('invalid_credentials');
    expect((await getDb().select().from(users).where(eq(users.id, userId)))[0]!.passwordHash).toBe('!');
  });

  it('an unused link to set one up dies with the permission', async () => {
    const p = await enter();
    await ask(p);
    await enter(false);
    expect((await confirm(mailed())).json().error).toBe('link_invalid');
    await enter(true);
    expect((await confirm(mailed())).json().error).toBe('link_invalid');
  });

  it('is refused while the account is suspended, works again after, and is refused once closed', async () => {
    const { token } = await setUp();
    await api.suspend(ID);
    expect((await spacesWith(token)).statusCode).toBe(401);
    const held = await signIn();
    expect([held.statusCode, held.json().error]).toEqual([423, 'suspended']);
    // Someone without the password learns nothing.
    expect((await signIn(EMAIL, 'not-the-password')).json().error).toBe('invalid_credentials');
    await post('/password-reset/request', { email: EMAIL });
    const reset = { token: mailer.lastLink(EMAIL)!.split('/').at(-1)!, password: 'a-third-quiet-password' };
    expect((await post('/password-reset/confirm', reset)).json().error).toBe('suspended');
    await api.resume(ID);
    expect((await signIn()).statusCode).toBe(200);
    expect((await post('/password-reset/confirm', reset)).statusCode).toBe(200);
    await api.close(ID);
    expect((await signIn(EMAIL, reset.password)).json().error).toBe('account_closed');
  });

  it('is not offered where Kinote cannot send email', async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL });
    const p = await enter();
    expect((await me(p.headers)).ownLogin).toBeUndefined();
    expect((await ask(p)).json().error).toBe('forbidden');
  });
});
