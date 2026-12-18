import { describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { MemoryMailer, type Mail, type Mailer } from '../src/mail.js';
import { TEST_PASSWORD, addMember, asUser, buildTestApp, createTenant, useTestDb } from './support/testkit.js';

const NEW_PASSWORD = 'another-long-password';

const post = (app: FastifyInstance, url: string, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, payload: payload as any, headers });

/** A mailer whose server is down: every send throws. */
function downMailer(): Mailer {
  return {
    publicUrl: 'https://wiki.example',
    brand: { companyLine: null, supportAddress: null },
    async send(_mail: Mail) {
      throw new Error('smtp down');
    },
  };
}

const to = (mailer: MemoryMailer, address: string) => mailer.sent.filter((m) => m.to === address);

/** Signs up with email on and opens the verification link; returns the session. */
async function verifiedUser(app: FastifyInstance, mailer: MemoryMailer, email: string) {
  await post(app, '/api/v1/auth/sign-up', { email, name: 'Mira', password: TEST_PASSWORD });
  const token = mailer.lastLink(email)!.split('/').at(-1)!;
  const res = await post(app, '/api/v1/auth/verify', { token, password: TEST_PASSWORD });
  expect(res.statusCode).toBe(200);
  const body = res.json();
  return { token: body.session.token as string, userId: body.user.id as string };
}

/** A verified owner and their workspace. */
async function workspace(app: FastifyInstance, mailer: MemoryMailer, email: string, input: { name: string; slug: string }) {
  const owner = await verifiedUser(app, mailer, email);
  const { tenant } = await createTenant(app, owner, input);
  return { owner, tenant, headers: asUser(owner, tenant.id) };
}

describe('account and security emails', () => {
  useTestDb();

  test('opening the verification link sends one welcome email with three first steps', async () => {
    const mailer = new MemoryMailer();
    const app = buildTestApp({ mailer });
    await verifiedUser(app, mailer, 'welcome@example.test');
    const welcome = to(mailer, 'welcome@example.test').filter((m) => m.subject === 'Welcome to Kinote');
    expect(welcome).toHaveLength(1);
    expect(welcome[0]!.text).toContain('https://wiki.example/new-workspace');
    expect(welcome[0]!.text).toMatch(/capture/i);
    expect(welcome[0]!.text).toMatch(/ask/i);
    expect(welcome[0]!.text).toMatch(/invite/i);
  });

  test('changing the password sends "Your Kinote password was changed" with a reset link', async () => {
    const mailer = new MemoryMailer();
    const app = buildTestApp({ mailer });
    const session = await verifiedUser(app, mailer, 'change@example.test');
    const res = await post(app, '/api/v1/auth/password', { current_password: TEST_PASSWORD, new_password: NEW_PASSWORD }, asUser(session));
    expect(res.statusCode).toBe(204);
    const changed = to(mailer, 'change@example.test').filter((m) => m.subject === 'Your Kinote password was changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]!.text).toContain('https://wiki.example/forgot-password');
    expect(changed[0]!.text).toMatch(/wasn't you/);
  });

  test('setting a new password from a reset link sends the same email', async () => {
    const mailer = new MemoryMailer();
    const app = buildTestApp({ mailer });
    await verifiedUser(app, mailer, 'reset@example.test');
    await post(app, '/api/v1/auth/password-reset/request', { email: 'reset@example.test' });
    const token = mailer.lastLink('reset@example.test')!.split('/').at(-1)!;
    expect((await post(app, '/api/v1/auth/password-reset/confirm', { token, password: NEW_PASSWORD })).statusCode).toBe(200);
    expect(to(mailer, 'reset@example.test').filter((m) => m.subject === 'Your Kinote password was changed')).toHaveLength(1);
  });

  test('issuing an agent token tells the admin who issued it', async () => {
    const mailer = new MemoryMailer();
    const app = buildTestApp({ mailer });
    const w = await workspace(app, mailer, 'admin-agent@example.test', { name: 'Surf studio', slug: 'surf-agent' });
    const agent = (await post(app, '/api/v1/agents', { name: 'Docs bot' }, w.headers)).json();
    const res = await post(app, `/api/v1/agents/${agent.id}/tokens`, { name: 'laptop', scopes: ['read'] }, w.headers);
    expect(res.statusCode).toBe(201);
    const mails = to(mailer, 'admin-agent@example.test').filter((m) => m.subject === 'New connection to your Kinote account');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('You issued an agent token for Docs bot in Surf studio.');
    expect(mails[0]!.text).toContain('https://wiki.example/w/surf-agent/admin/agents');
  });

  test('adding a source tells the admin who added it', async () => {
    const mailer = new MemoryMailer();
    const app = buildTestApp({ mailer });
    const w = await workspace(app, mailer, 'admin-source@example.test', { name: 'Surf studio', slug: 'surf-source' });
    const space = await post(app, '/api/v1/spaces', { name: 'Feeds', slug: 'feeds' }, w.headers);
    expect(space.statusCode).toBe(201);
    const res = await post(app, '/api/v1/sources', { name: 'Zapier feed', target_space_id: space.json().id }, w.headers);
    expect(res.statusCode).toBe(201);
    const mails = to(mailer, 'admin-source@example.test').filter((m) => m.subject === 'New connection to your Kinote account');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('You added a source called Zapier feed to Surf studio.');
    expect(mails[0]!.text).toContain('https://wiki.example/w/surf-source/admin/sources');
  });

  test('deleting a workspace tells every member, the owner included, once each', async () => {
    const mailer = new MemoryMailer();
    const app = buildTestApp({ mailer });
    const w = await workspace(app, mailer, 'owner-del@example.test', { name: 'Surf studio', slug: 'surf-delete' });
    await addMember(w.tenant.id, (await verifiedUser(app, mailer, 'member-del@example.test')).userId, 'member');
    await addMember(w.tenant.id, (await verifiedUser(app, mailer, 'viewer-del@example.test')).userId, 'viewer');
    const res = await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: w.headers });
    expect(res.statusCode).toBe(204);
    for (const address of ['owner-del@example.test', 'member-del@example.test', 'viewer-del@example.test']) {
      const mails = to(mailer, address).filter((m) => m.subject === 'Surf studio was deleted');
      expect(mails, address).toHaveLength(1);
    }
  });

  test('with the mail server down, every triggering request still answers as usual', async () => {
    // Set up with a working mailer, then send every request through an api whose mail server is down.
    const mailer = new MemoryMailer();
    const w = await workspace(buildTestApp({ mailer }), mailer, 'down@example.test', { name: 'Down', slug: 'down-mail' });
    const app = buildTestApp({ mailer: downMailer() });
    const changed = await post(app, '/api/v1/auth/password', { current_password: TEST_PASSWORD, new_password: NEW_PASSWORD }, w.headers);
    expect(changed.statusCode).toBe(204);
    const agent = (await post(app, '/api/v1/agents', { name: 'Bot' }, w.headers)).json();
    expect((await post(app, `/api/v1/agents/${agent.id}/tokens`, { name: 'k', scopes: ['read'] }, w.headers)).statusCode).toBe(201);
    const space = (await post(app, '/api/v1/spaces', { name: 'Feeds', slug: 'feeds' }, w.headers)).json();
    expect((await post(app, '/api/v1/sources', { name: 'Feed', target_space_id: space.id }, w.headers)).statusCode).toBe(201);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/tenant', headers: w.headers })).statusCode).toBe(204);
  });
});
