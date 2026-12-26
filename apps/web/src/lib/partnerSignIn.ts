import type { MeResponse, SpaceResponse } from '@kinote/contracts';
import type { Session } from './session.js';

// Someone a partner lets into its client's workspace, by a one-time link or a login of their own: they see no plan,
// members or keys. The server refuses all of that; these helpers keep it off the screen.

/** What the link's page does first. A secret is `lwsil_` and 43 characters, after the `#` so no server logs it. */
export type PartnerLinkStep = { do: 'sign-in'; secret: string } | { do: 'ask'; secret: string; signedInAs: string } | { do: 'over' };

export function partnerLinkStep(hash: string, session: Session | null): PartnerLinkStep {
  const secret = hash.replace(/^#/, '');
  if (!/^lwsil_[\w-]{43}$/.test(secret)) return { do: 'over' };
  // Never swap someone's own Kinote session for another person's without a word.
  if (session && !session.partnerSignIn && !session.ownLogin) return { do: 'ask', secret, signedInAs: session.user.name };
  return { do: 'sign-in', secret };
}

/**
 * Where files dropped on Home go: the Inbox, or without one the first space the person may write in. Not the Internal
 * space: the booking bot would never find a file put there, and nobody chose that.
 */
export function homeUploadSpace<T extends Pick<SpaceResponse, 'kind' | 'myRole' | 'archivedAt' | 'internal'>>(spaces: readonly T[]): T | null {
  const writable = spaces.filter((s) => !s.internal && s.archivedAt === null && s.myRole !== null && s.myRole !== 'viewer');
  return writable.find((s) => s.kind === 'inbox') ?? writable[0] ?? null;
}

/** The secret in the link that confirms a login of their own (`lwpl_` and 43 characters after the `#`), or null. */
export function ownLoginSecret(hash: string): string | null {
  const secret = hash.replace(/^#/, '');
  return /^lwpl_[\w-]{43}$/.test(secret) ? secret : null;
}

/** What /account is for this person: password and sessions, setting up a login of their own, or nothing at all. */
export function accountPage(me: Pick<MeResponse, 'partnerSignIn' | 'ownLogin'>): 'account' | 'set-up' | 'none' {
  if (!me.partnerSignIn || me.ownLogin === 'set') return 'account';
  return me.ownLogin === 'offered' ? 'set-up' : 'none';
}
