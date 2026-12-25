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
  };
}
