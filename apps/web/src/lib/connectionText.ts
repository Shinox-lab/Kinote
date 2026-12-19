/**
 * The connection text: one value an app pastes to connect to Kinote, instead of four copied by hand.
 * `kinote-connect:v1:` then unpadded base64url of UTF-8 JSON. Documented in docs/agent-results.md; built in the
 * browser from the issue response, never stored by the server.
 */
export const CONNECTION_PREFIX = 'kinote-connect:v1:';

export interface ConnectionSpace {
  id: string;
  name: string;
  role: 'viewer' | 'editor';
}

export interface ConnectionPayload {
  v: 1;
  address: string;
  key: string;
  workspace: string;
  spaces: ConnectionSpace[];
  expires_at: string | null;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function encodeConnectionText(input: {
  address: string;
  key: string;
  workspace: string;
  spaces: ConnectionSpace[];
  expiresAt: string | null;
}): string {
  const payload: ConnectionPayload = {
    v: 1,
    address: input.address,
    key: input.key,
    workspace: input.workspace,
    spaces: input.spaces.map(({ id, name, role }) => ({ id, name, role })),
    expires_at: input.expiresAt,
  };
  return CONNECTION_PREFIX + toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

export function decodeConnectionText(text: string): ConnectionPayload {
  if (!text.startsWith(CONNECTION_PREFIX)) throw new Error('Not a Kinote connection text.');
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(text.slice(CONNECTION_PREFIX.length)))) as ConnectionPayload;
  if (payload.v !== 1) throw new Error('Unknown connection text version.');
  return payload;
}
