import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { accountPage, homeUploadSpace, ownLoginSecret, partnerLinkStep } from '../src/lib/partnerSignIn.js';
import { endSession, signedOutAt, startSession } from '../src/lib/queryClient.js';
import { loadSession, saveSession, type Session } from '../src/lib/session.js';

const user = { id: '3f1c2b0e-6d2c-4a52-9c83-8f1f7c2b1a11', name: 'Ada', email: 'ada@example.test' };
const kinote: Session = { token: 'lws_a', user, tenantId: null, tenantSlug: null };
const SECRET = `lwsil_${'a'.repeat(43)}`;

describe('opening a partner sign-in link', () => {
  test('signs in with the secret after the #', () => {
    expect(partnerLinkStep(`#${SECRET}`, null)).toEqual({ do: 'sign-in', secret: SECRET });
  });
  test('asks first when someone is signed in to Kinote here, and not when it was a partner link before', () => {
    expect(partnerLinkStep(`#${SECRET}`, kinote)).toEqual({ do: 'ask', secret: SECRET, signedInAs: 'Ada' });
    expect(partnerLinkStep(`#${SECRET}`, { ...kinote, partnerSignIn: true })).toEqual({ do: 'sign-in', secret: SECRET });
  });
  test('does not ask someone it let in before, who is signed in with their own login', () => {
    expect(partnerLinkStep(`#${SECRET}`, { ...kinote, ownLogin: true })).toEqual({ do: 'sign-in', secret: SECRET });
  });
  test('a link without its secret is over', () => {
    for (const hash of ['', '#', '#other']) expect(partnerLinkStep(hash, null)).toEqual({ do: 'over' });
  });
});

describe('the session of someone a partner let in', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const auth = { user, session: { token: 'lws_b', expiresAt: '2027-01-01T00:00:00.000Z' } };

  test('is remembered as such, also once a workspace is chosen', () => {
    startSession(auth, { partnerSignIn: true });
    expect(loadSession()?.partnerSignIn).toBe(true);
    saveSession({ ...loadSession()!, tenantSlug: 'spa' });
    expect(loadSession()).toMatchObject({ partnerSignIn: true, tenantSlug: 'spa' });
  });
  test('ends at a page that sends them back to their dashboard; anyone else signs in again', () => {
    startSession(auth, { partnerSignIn: true });
    expect(endSession()).toBe('/signed-out');
    startSession(auth);
    expect(loadSession()?.partnerSignIn).toBeUndefined();
    expect(endSession()).toBe('/sign-in');
  });
});

describe('the link that confirms their own login', () => {
  test('is read from after the #', () => {
    const secret = `lwpl_${'a'.repeat(43)}`;
    expect(ownLoginSecret(`#${secret}`)).toBe(secret);
    for (const hash of ['', '#', '#other', `#${SECRET}`]) expect(ownLoginSecret(hash)).toBeNull();
  });
  test('and what their account page shows follows what they have', () => {
    expect(accountPage({ partnerSignIn: false })).toBe('account');
    expect(accountPage({ partnerSignIn: true })).toBe('none');
    expect(accountPage({ partnerSignIn: true, ownLogin: 'offered' })).toBe('set-up');
    expect(accountPage({ partnerSignIn: true, ownLogin: 'set' })).toBe('account');
  });
});

describe('a session that ends twice at once: signing out, and a call the server refuses for it', () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) });
  });
  afterEach(() => void vi.unstubAllGlobals());
  const auth = { user, session: { token: 'lws_b', expiresAt: '2027-01-01T00:00:00.000Z' } };

  test('goes to the same place both times', () => {
    startSession(auth, { partnerSignIn: true });
    expect([endSession(), endSession()]).toEqual(['/signed-out', '/signed-out']);
    expect(signedOutAt()).toBe('/signed-out');
    startSession(auth);
    expect([endSession(), endSession()]).toEqual(['/sign-in', '/sign-in']);
    expect(signedOutAt()).toBe('/sign-in');
  });
});

describe('where a file dropped on Home goes', () => {
  const space = (id: string, kind: 'normal' | 'inbox', myRole: 'viewer' | 'editor') => ({ id, kind, myRole, name: id, archivedAt: null });
  test('the Inbox when there is one, else a space they may write in, else nowhere', () => {
    const [read, write, inbox] = [space('site', 'normal', 'viewer'), space('spa', 'normal', 'editor'), space('in', 'inbox', 'editor')];
    expect(homeUploadSpace([read, write, inbox])?.id).toBe('in');
    expect(homeUploadSpace([read, write])?.id).toBe('spa');
    expect(homeUploadSpace([read])).toBeNull();
  });
  test('never the Internal space, whatever comes first: what is there is hidden from the booking bot', () => {
    const [spa, internal] = [space('spa', 'normal', 'editor'), { ...space('internal', 'normal', 'editor'), internal: true }];
    expect(homeUploadSpace([internal, spa])?.id).toBe('spa');
    expect(homeUploadSpace([internal])).toBeNull();
  });
});
