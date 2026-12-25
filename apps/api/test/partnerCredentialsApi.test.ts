import { describe, test, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { InfoSchema, IssuedPartnerCredentialSchema, PartnerCredentialSchema, PartnerCredentialsReplySchema } from '@kinote/contracts';
import { getDb, partnerCredentials, partnerEvents, partners, users } from '@kinote/db';
import { buildTestApp, useTestDb } from './support/testkit.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

const TOKEN = 'a'.repeat(40);
const headers = { authorization: `Bearer ${TOKEN}` };

describe('partner credentials over the control-plane API', () => {
  const app = buildTestApp({ controlPlaneTokens: [TOKEN], publicUrl: PUBLIC_URL });
  useTestDb();

  const url = (key: string, id?: string) => `/internal/v1/partners/${key}/credentials${id ? `/${id}` : ''}`;
  const list = (key: string) => app.inject({ method: 'GET', url: url(key), headers });
  const issue = (key: string, payload: object = { name: 'Acme' }) => app.inject({ method: 'POST', url: url(key), headers, payload });
  const revoke = (key: string, id: string) => app.inject({ method: 'DELETE', url: url(key, id), headers });

  test('info names the feature', async () => {
    const info = InfoSchema.parse((await app.inject({ method: 'GET', url: '/internal/v1/info', headers })).json());
    expect(info.features).toContain('partner_credentials');
  });

  test('the first one makes the partner; it opens an account at once; its workspace carries the key', async () => {
    expect((await list('acme')).json()).toEqual({ credentials: [] });
    const res = await issue('acme');
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const { token, credential } = IssuedPartnerCredentialSchema.parse(res.json());
    expect(token).toMatch(/^lwptr_/);
    const opened = await partnerClient(app, token).open(spa());
    expect(opened.statusCode).toBe(201);
    const tenant = await app.inject({ method: 'GET', url: `/internal/v1/tenants/${opened.json().account_id}`, headers });
    expect(tenant.json().partner).toBe('acme');
    const [partner] = await getDb().select().from(partners).where(eq(partners.key, 'acme'));
    expect(partner!.name).toBe('Acme');
    expect(credential.revokedAt).toBeNull();
  });

  test('a second one joins the same partner, also one made by the server command, and keeps its name', async () => {
    const made = await makePartner('acme');
    expect((await issue('acme', { name: 'Renamed' })).statusCode).toBe(201);
    const rows = await getDb().select().from(partners);
    expect(rows.map((p) => [p.id, p.name])).toEqual([[made.partnerId, 'acme']]);
    expect(PartnerCredentialsReplySchema.parse((await list('acme')).json()).credentials).toHaveLength(2);
  });

  test('two at the same moment: one partner, two working credentials', async () => {
    const answers = await Promise.all([issue('acme'), issue('acme')]);
    expect(answers.map((a) => a.statusCode)).toEqual([201, 201]);
    expect(await getDb().select().from(partners)).toHaveLength(1);
    expect(await getDb().select().from(users)).toHaveLength(1);
    for (const a of answers) expect((await partnerClient(app, a.json().token).read(spa().external_id)).statusCode).toBe(404);
  });

  test('the list never shows a secret, and only the hash is stored', async () => {
    const { token } = (await issue('acme')).json();
    const secret = token.split('.')[1] as string;
    const res = await list('acme');
    expect(res.body).not.toContain(secret);
    expect(res.json().credentials[0].prefix).toBe(secret.slice(0, 8));
    expect(JSON.stringify(await getDb().select().from(partnerCredentials))).not.toContain(secret);
  });

  test('revoking stops it at once, can be repeated, and leaves the others', async () => {
    const first = (await issue('acme')).json();
    const second = (await issue('acme')).json();
    const gone = await revoke('acme', first.credential.id);
    expect(gone.statusCode).toBe(200);
    const at = PartnerCredentialSchema.parse(gone.json()).revokedAt;
    expect(at).not.toBeNull();
    expect((await revoke('acme', first.credential.id)).json().revokedAt).toBe(at);
    expect((await partnerClient(app, first.token).read(spa().external_id)).statusCode).toBe(401);
    expect((await partnerClient(app, second.token).read(spa().external_id)).statusCode).toBe(404);
    const events = await getDb().select().from(partnerEvents).where(eq(partnerEvents.action, 'credential.revoke'));
    expect(events).toHaveLength(1);
  });

  test("another partner's credential, an unknown one and a malformed id are not found, and nothing is revoked", async () => {
    const other = await makePartner('other');
    await makePartner('acme');
    for (const [key, id] of [['acme', other.credentialId], ['nobody', other.credentialId], ['acme', 'not-an-id']] as const) {
      const res = await revoke(key, id);
      expect([res.statusCode, res.json().error]).toEqual([404, 'not_found']);
    }
    expect((await partnerClient(app, other.token).read(spa().external_id)).statusCode).toBe(404);
  });

  test('a bad key, a missing or bad name are 400 and make nothing', async () => {
    for (const res of [await list('Bad_Key'), await issue('Bad_Key'), await issue('x'), await issue('acme', {}), await issue('acme', { name: '  ' }), await issue('acme', { name: 'Acme', key: 'other' })]) {
      expect([res.statusCode, res.json().error]).toEqual([400, 'validation_failed']);
    }
    expect(await getDb().select().from(partners)).toHaveLength(0);
  });

  test('a partner credential, or no token, cannot use these', async () => {
    const p = await makePartner('acme');
    for (const h of [{}, { authorization: `Bearer ${p.token}` }]) {
      expect((await app.inject({ method: 'POST', url: url('acme'), headers: h, payload: { name: 'Acme' } })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: url('acme'), headers: h })).statusCode).toBe(401);
    }
  });
});
