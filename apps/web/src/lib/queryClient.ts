import type { AuthResponse } from '@kinote/contracts';
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { isUnauthenticated } from './api.js';
import { clearSession, loadSession, saveSession } from './session.js';

type SignedOutAt = '/sign-in' | '/signed-out';

let onUnauthenticated: (next: SignedOutAt) => void = () => {};

/** What to do once the session is gone (the router sends the user to `next`). */
export function setUnauthenticatedHandler(handler: (next: SignedOutAt) => void): void {
  onUnauthenticated = handler;
}

/** Where the person of the session that ended last goes. */
let lastEnded: SignedOutAt = '/sign-in';
export const signedOutAt = (): SignedOutAt => lastEnded;

/**
 * Forgets the session and every cached answer that belonged to it. Answers where its person goes next: the same place
 * when it had just ended, as when they sign out while another call is being refused.
 */
export function endSession(): SignedOutAt {
  const session = loadSession();
  if (session) lastEnded = session.partnerSignIn ? '/signed-out' : '/sign-in';
  clearSession();
  queryClient.clear();
  return lastEnded;
}

function onError(err: unknown): void {
  // The API says the session is no longer valid: drop it and go to sign-in.
  if (isUnauthenticated(err)) {
    onUnauthenticated(endSession());
  }
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    // A failed read shows its sentence; the user retries by acting, not by silent polling.
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15_000 },
  },
});

/** Starts the session of a fresh sign-in or sign-up; the workspace is chosen once the shell opens one. */
export function startSession(auth: AuthResponse, o: { partnerSignIn?: true } = {}): void {
  queryClient.clear();
  saveSession({ token: auth.session.token, user: auth.user, tenantId: null, tenantSlug: null, ...o });
}
