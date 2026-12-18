import { describe, test, expect } from 'vitest';
import { decodeConnectionText, encodeConnectionText } from '../src/lib/connectionText.js';

const input = {
  address: 'https://kinote.example/mcp',
  key: 'kn_agent_abc123',
  workspace: 'shinox',
  spaces: [{ id: '7fefbb96-0000-4000-8000-000000000000', name: 'Clínica — ABC', role: 'editor' as const }],
  expiresAt: '2027-03-18T00:00:00.000Z',
};

describe('connection text', () => {
  test('round-trips through the kinote-connect:v1: format', () => {
    const text = encodeConnectionText(input);
    expect(text.startsWith('kinote-connect:v1:')).toBe(true);
    expect(decodeConnectionText(text)).toEqual({
      v: 1,
      address: input.address,
      key: input.key,
      workspace: 'shinox',
      spaces: input.spaces,
      expires_at: input.expiresAt,
    });
  });

  test('is unpadded base64url', () => {
    for (const key of ['a', 'ab', 'abc', 'abcd']) {
      const body = encodeConnectionText({ ...input, key }).slice('kinote-connect:v1:'.length);
      expect(body).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  test('a key that never expires reads expires_at: null', () => {
    expect(decodeConnectionText(encodeConnectionText({ ...input, expiresAt: null })).expires_at).toBeNull();
  });

  test('anything else is not a connection text', () => {
    expect(() => decodeConnectionText('kn_agent_abc123')).toThrow();
  });
});
