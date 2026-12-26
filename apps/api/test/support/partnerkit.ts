import type { FastifyInstance } from 'fastify';
import { createPartner, issueCredential } from '../../src/partner/credentials.js';

/** A partner with one credential, made the way the server command makes it. */
export async function makePartner(key = 'shinox'): Promise<{ partnerId: string; token: string; credentialId: string }> {
  const partner = await createPartner(key, key);
  const credential = await issueCredential(key);
  return { partnerId: partner.id, token: credential.token, credentialId: credential.id };
}

export const PUBLIC_URL = 'https://wiki.example';

/** A valid request to open an account; the same external_id every time unless one is given. */
export const spa = (over: Partial<Record<'external_id' | 'name' | 'template' | 'timezone', string>> = {}) => ({
  external_id: '3b0f8c1e-5a77-4d0e-9a39-2f4a6c0b1d2e',
  name: 'Test Spa',
  template: 'salon',
  timezone: 'Asia/Kuala_Lumpur',
  ...over,
});

/** Calls the partner API with a credential. */
export function partnerClient(app: FastifyInstance, token: string) {
  const call = (method: 'GET' | 'POST' | 'DELETE', path: string, payload?: object) =>
    app.inject({ method, url: `/api/v1/partner${path}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
  return {
    open: (body: object = spa()) => call('POST', '/accounts', body),
    read: (externalId: string) => call('GET', `/accounts/${externalId}`),
    newKey: (externalId: string) => call('POST', `/accounts/${externalId}/keys`),
    revoke: (externalId: string, keyId: string) => call('DELETE', `/accounts/${externalId}/keys/${keyId}`),
    suspend: (externalId: string) => call('POST', `/accounts/${externalId}/suspend`),
    resume: (externalId: string) => call('POST', `/accounts/${externalId}/resume`),
    close: (externalId: string) => call('DELETE', `/accounts/${externalId}`),
    link: (externalId: string, body: object = { person_ref: 'p-1', name: 'Ada' }) => call('POST', `/accounts/${externalId}/sign-in-links`, body),
    people: (externalId: string) => call('GET', `/accounts/${externalId}/people`),
    remove: (externalId: string, personRef: string) => call('DELETE', `/accounts/${externalId}/people/${encodeURIComponent(personRef)}`),
  };
}

/** Opens a sign-in link as the browser does: the secret after `#` goes in the body. */
export const useLink = (app: FastifyInstance, url: string) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/partner-sign-in', payload: { token: new URL(url).hash.slice(1) } });

/** A person of the client's, signed in through a link; `headers` act in the client's workspace. */
export async function signInPerson(app: FastifyInstance, api: ReturnType<typeof partnerClient>, externalId: string, personRef = 'p-1', name = 'Ada') {
  const link = await api.link(externalId, { person_ref: personRef, name });
  if (link.statusCode !== 201) throw new Error(link.body);
  const res = await useLink(app, link.json().url);
  if (res.statusCode !== 200) throw new Error(res.body);
  const { user, session, joined } = res.json();
  return { userId: user.id as string, token: session.token as string, headers: { authorization: `Bearer ${session.token}`, 'x-tenant-id': joined.tenant.id as string } };
}
