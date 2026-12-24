import { createPartner, issueCredential } from '../../src/cli/partner.js';

/** A partner with one credential, made the way the server command makes it. */
export async function makePartner(key = 'shinox'): Promise<{ partnerId: string; token: string; credentialId: string }> {
  const partner = await createPartner(key, key);
  const credential = await issueCredential(key);
  return { partnerId: partner.id, token: credential.token, credentialId: credential.id };
}
