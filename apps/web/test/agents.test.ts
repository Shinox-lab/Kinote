import { day } from '../src/lib/when.js';
import { describe, expect, test } from 'vitest';
import type { Agent } from '@kinote/contracts';
import {
  ADD_AGENT_NOTE,
  OFFERED_SCOPES,
  REVIEW_SWITCH,
  reviewCause,
  rowStatus,
  spaceAbilities,
  stopConfirmText,
  summaryLines,
  writesHaveNowhereToGo,
} from '../src/lib/agents.js';

const agent = (grants: Array<'viewer' | 'editor'>, tokenScopes: Array<Array<'read' | 'capture' | 'edit'>> = []): Agent => ({
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Bot',
  owner: { id: '00000000-0000-4000-8000-000000000002', name: 'Olive', role: 'owner' },
  createdAt: '2026-11-16T00:00:00.000Z',
  disabledAt: null,
  dailyAiLimit: null,
  alwaysReview: true,
  approveInClient: true,
  grants: grants.map((role, i) => ({ spaceId: `00000000-0000-4000-8000-00000000001${i}`, spaceName: `S${i}`, role })),
  tokens: tokenScopes.map((scopes, i) => ({
    id: `00000000-0000-4000-8000-00000000002${i}`,
    name: 't',
    createdAt: '2026-11-16T00:00:00.000Z',
    expiresAt: null,
    prefix: 'abcdefgh',
    lastUsedAt: null,
    revokedAt: null,
    lastRefusedAt: null,
    lastRefusedReason: null,
    scopes,
  })),
  waiting: { versions: 0, suggestions: 0, captures: 0, total: 0 },
  refusals: { last24h: 0, recent: [] },
  review: [],
});

describe('agents page helpers', () => {
  test('writes with no editor space have nowhere to go', () => {
    expect(writesHaveNowhereToGo(agent(['viewer']), ['read', 'capture'])).toEqual({ capture: true, edit: false });
    expect(writesHaveNowhereToGo(agent([]), ['edit'])).toEqual({ capture: false, edit: true });
    expect(writesHaveNowhereToGo(agent(['viewer', 'editor']), ['read', 'capture', 'edit'])).toEqual({ capture: false, edit: false });
    expect(writesHaveNowhereToGo(agent(['viewer']), ['read'])).toEqual({ capture: false, edit: false });
  });

  test('without scopes it looks at the live tokens', () => {
    expect(writesHaveNowhereToGo(agent(['viewer'], [['read', 'capture'], ['edit']]))).toEqual({ capture: true, edit: true });
    expect(writesHaveNowhereToGo(agent(['viewer'], [['read']]))).toEqual({ capture: false, edit: false });
  });

  test('every scope is offered', () => {
    expect(OFFERED_SCOPES).toEqual(['read', 'capture', 'edit']);
  });
});

const NOW = new Date('2026-12-18T12:00:00.000Z');
const S0 = '00000000-0000-4000-8000-000000000010';
const S1 = '00000000-0000-4000-8000-000000000011';
/** An agent with one grant per role, keys with these scopes, and the review state of each space. */
function withReview(a: Agent, alwaysReview: boolean, spaceRequires: boolean[]): Agent {
  return {
    ...a,
    alwaysReview,
    review: a.grants.map((g, i) => ({ spaceId: g.spaceId, spaceName: g.spaceName, spaceRequiresReview: spaceRequires[i]!, changesWait: spaceRequires[i]! || alwaysReview })),
  };
}

describe('review cause and abilities', () => {
  test('the cause is the space, the agent, both, or nothing', () => {
    const r = (spaceRequiresReview: boolean) => ({ spaceRequiresReview, changesWait: true });
    expect(reviewCause({ spaceRequiresReview: false, changesWait: false }, false)).toBeNull();
    expect(reviewCause(r(true), false)).toBe('space');
    expect(reviewCause(r(false), true)).toBe('agent');
    expect(reviewCause(r(true), true)).toBe('both');
  });

  test('what it can do in a space is its role intersected with any active key', () => {
    const a = agent(['editor', 'viewer'], [['read'], ['edit']]);
    expect(spaceAbilities(a, S0, NOW)).toEqual(['read', 'edit']);
    expect(spaceAbilities(a, S1, NOW)).toEqual(['read']);
    const revoked = { ...a, tokens: a.tokens.map((t) => ({ ...t, revokedAt: '2026-12-01T00:00:00.000Z' })) };
    expect(spaceAbilities(revoked, S0, NOW)).toEqual([]);
  });
});

describe('summary lines', () => {
  const base = (alwaysReview: boolean, spaceRequires: boolean) =>
    withReview(
      { ...agent(['editor'], [['read', 'edit']]), grants: [{ spaceId: S0, spaceName: 'Clinic', role: 'editor' }] },
      alwaysReview,
      [spaceRequires]
    );
  const withKey = (a: Agent, expiresAt: string | null): Agent => ({ ...a, tokens: a.tokens.map((t) => ({ ...t, name: 'Booking app', expiresAt })) });

  test('one sentence per space for each of the four space and agent combinations', () => {
    expect(summaryLines(base(false, false), NOW)[0]).toBe('Can read and edit Clinic · changes go live without review.');
    expect(summaryLines(base(true, false), NOW)[0]).toBe('Can read and edit Clinic · changes wait for review (set on this agent).');
    expect(summaryLines(base(false, true), NOW)[0]).toBe('Can read and edit Clinic · changes wait for review (set on the space).');
    expect(summaryLines(base(true, true), NOW)[0]).toBe('Can read and edit Clinic · changes wait for review (set on the space and this agent).');
  });

  test('the key line names the newest active key and when it expires', () => {
    expect(summaryLines(withKey(base(false, false), '2027-03-18T00:00:00.000Z'), NOW).at(-1)).toBe(`Key ‘Booking app’ expires ${day('2027-03-18T00:00:00.000Z')}.`);
    expect(summaryLines(withKey(base(false, false), null), NOW).at(-1)).toBe('Key ‘Booking app’ never expires.');
  });

  test('no active key, and no grants', () => {
    const noKey = { ...base(false, false), tokens: [] };
    expect(summaryLines(noKey, NOW)).toEqual(['Editor on Clinic · changes go live without review.', 'No active key.']);
    const nothing = { ...agent([], []), review: [] };
    expect(summaryLines(nothing, NOW)).toEqual(['No spaces yet: give it access to a space below.', 'No active key.']);
  });
});

describe('row status', () => {
  const a = agent(['editor'], [['read']]);
  test('waiting changes, hidden at zero', () => {
    expect(rowStatus({ ...a, waiting: { versions: 14, suggestions: 3, captures: 0, total: 17 } }, NOW).waiting).toBe('17 changes waiting for review');
    expect(rowStatus({ ...a, waiting: { versions: 1, suggestions: 0, captures: 0, total: 1 } }, NOW).waiting).toBe('1 change waiting for review');
    expect(rowStatus(a, NOW).waiting).toBeNull();
  });

  test('refusals today with the latest reason', () => {
    const refused = { ...a, refusals: { last24h: 3, recent: [{ at: '2026-12-18T11:58:00.000Z', source: 'sign_in' as const, tool: null, reason: 'key expired' }] } };
    expect(rowStatus(refused, NOW).refused).toBe('Refused 3× today: key expired');
    expect(rowStatus(a, NOW).refused).toBeNull();
  });

  test('the expiry warning shows only when there is nothing else to show', () => {
    const soon = { ...a, tokens: a.tokens.map((t) => ({ ...t, expiresAt: '2026-12-23T00:00:00.000Z' })) };
    expect(rowStatus(soon, NOW).expiry).toBe('Key expires in 5 days');
    expect(rowStatus({ ...soon, waiting: { versions: 1, suggestions: 0, captures: 0, total: 1 } }, NOW).expiry).toBeNull();
    const far = { ...a, tokens: a.tokens.map((t) => ({ ...t, expiresAt: '2027-03-18T00:00:00.000Z' })) };
    expect(rowStatus(far, NOW).expiry).toBeNull();
  });

  test('last used', () => {
    expect(rowStatus(a, NOW).lastUsed).toBe('Never used');
    const used = { ...a, tokens: a.tokens.map((t) => ({ ...t, lastUsedAt: '2026-12-18T11:58:00.000Z' })) };
    expect(rowStatus(used, NOW).lastUsed).toBe('Last used 2 min ago');
  });
});

describe('stop and undo text', () => {
  const plan = { captures: 0, created: 17, edited: 2, deleted: 1, moved: 0, restored: 0, suggestions: 3, kept: 1, filesNotUndone: [] };
  test('matches the copy, with the warning and the counted button', () => {
    expect(stopConfirmText('ABC Clinic bot', 'the last 7 days', plan)).toEqual({
      text:
        'Stop ABC Clinic bot and undo what it did in the last 7 days. This deletes 17 pages it created, puts back 2 pages it edited, brings back 1 page it deleted and withdraws 3 waiting changes. 1 page a person changed since stays.',
      warning: 'Anything that uses these pages will no longer find them.',
      button: 'Stop and delete 17 pages',
    });
  });

  test('other kinds, files left as they are, and nothing to undo', () => {
    const out = stopConfirmText('Bot', null, { ...plan, created: 0, edited: 0, deleted: 0, suggestions: 0, kept: 0, captures: 4, moved: 1, restored: 1, filesNotUndone: [{ id: 'f', title: 'prices.csv' }] });
    expect(out.text).toBe(
      'Stop Bot and undo everything it did. This undoes 4 captures, moves back 1 page it moved and deletes again 1 page it restored. 1 file it replaced stays as it is: open it to go back a version.'
    );
    expect(out.warning).toBeNull();
    expect(out.button).toBe('Stop and undo');
    expect(stopConfirmText('Bot', 'the last hour', { ...plan, created: 0, edited: 0, deleted: 0, suggestions: 0, kept: 0 }).text).toBe(
      'Stop Bot. It did nothing to undo in the last hour.'
    );
  });
});

describe('copy', () => {
  test('the review switch and the add-agent note, word for word', () => {
    expect(REVIEW_SWITCH.label).toBe("Always review this agent's changes");
    expect(REVIEW_SWITCH.hint).toBe(
      "Captures, new pages, edits and deletions from this agent wait for a person's approval, even in spaces that don't require review. A space that requires review holds them either way."
    );
    expect(ADD_AGENT_NOTE).toBe("Its changes follow each space's review setting. Turn on Always review for an agent you don't fully trust.");
  });
});
