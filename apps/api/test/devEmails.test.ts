import { describe, expect, it } from 'vitest';
import { EMAIL_SAMPLES } from '@kinote/shared';
import { buildTestApp } from './support/testkit.js';

describe('email preview page', () => {
  it('lists every sample and shows each as html or text', async () => {
    const app = buildTestApp({ devEmails: { brand: { companyLine: 'Kinote by Shinox Solutions', supportAddress: null } }, rateLimitStore: 'memory' });
    const list = await app.inject({ method: 'GET', url: '/dev/emails' });
    expect(list.statusCode).toBe(200);
    for (const id of Object.keys(EMAIL_SAMPLES)) expect(list.body).toContain(`/dev/emails/${id}`);

    const html = await app.inject({ method: 'GET', url: '/dev/emails/invitation' });
    expect(html.statusCode).toBe(200);
    expect(html.headers['content-type']).toMatch(/text\/html/);
    expect(html.body).toContain('Join Surf studio on Kinote');
    expect(html.body).toContain('Kinote by Shinox Solutions');

    const text = await app.inject({ method: 'GET', url: '/dev/emails/invitation?format=text' });
    expect(text.headers['content-type']).toMatch(/text\/plain/);
    expect(text.body).toContain('Accept the invitation: https://');

    expect((await app.inject({ method: 'GET', url: '/dev/emails/nope' })).statusCode).toBe(404);
  });

  it('is not there unless turned on', async () => {
    const app = buildTestApp({ rateLimitStore: 'memory' });
    // Unknown routes are refused before routing (401), like any other path that isn't there.
    const res = await app.inject({ method: 'GET', url: '/dev/emails' });
    expect(res.statusCode).not.toBe(200);
    expect(res.body).not.toContain('/dev/emails/invitation');
  });
});
