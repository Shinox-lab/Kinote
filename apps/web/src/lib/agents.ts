import type { Agent, AgentScope, StopPreview } from '@kinote/contracts';
import { relativeTime } from './updates.js';

/** Scopes the token form offers. */
export const OFFERED_SCOPES: readonly AgentScope[] = ['read', 'capture', 'edit'];

/**
 * Which writes go nowhere because the agent can edit no space: every capture would be refused (`capture`), every
 * edit would only be a suggestion (`edit`). With `scopes`, for a token about to be issued; without, for the agent's
 * live tokens.
 */
export function writesHaveNowhereToGo(agent: Agent, scopes?: readonly AgentScope[], now: Date = new Date()): { capture: boolean; edit: boolean } {
  const has = (scope: AgentScope) =>
    scopes
      ? scopes.includes(scope)
      : agent.tokens.some((t) => !t.revokedAt && (!t.expiresAt || new Date(t.expiresAt) > now) && t.scopes.includes(scope));
  const noEditor = !agent.grants.some((g) => g.role === 'editor');
  return { capture: noEditor && has('capture'), edit: noEditor && has('edit') };
}

/** The agent's review switch, word for word from the design. */
export const REVIEW_SWITCH = {
  label: "Always review this agent's changes",
  hint: "Captures, new pages, edits and deletions from this agent wait for a person's approval, even in spaces that don't require review. A space that requires review holds them either way.",
} as const;

/** Under the add-agent form: what a new agent's changes follow. */
export const ADD_AGENT_NOTE = "Its changes follow each space's review setting. Turn on Always review for an agent you don't fully trust.";

type ReviewRow = Pick<Agent['review'][number], 'spaceRequiresReview' | 'changesWait'>;
export type ReviewCause = 'space' | 'agent' | 'both' | null;

/** Why its changes wait in a space: the space requires review, the agent is always reviewed, both, or nothing holds them. */
export function reviewCause(r: ReviewRow, alwaysReview: boolean): ReviewCause {
  if (!r.changesWait) return null;
  if (r.spaceRequiresReview && alwaysReview) return 'both';
  return r.spaceRequiresReview ? 'space' : 'agent';
}

const isActive = (t: Agent['tokens'][number], now: Date) => !t.revokedAt && (!t.expiresAt || new Date(t.expiresAt) > now);

/**
 * What the agent can do directly in a space: its role (an editor reads, captures and edits; a viewer only reads, its
 * edits there become suggestions) intersected with the abilities of any of its active keys.
 */
export function spaceAbilities(agent: Agent, spaceId: string, now: Date = new Date()): AgentScope[] {
  const role = agent.grants.find((g) => g.spaceId === spaceId)?.role;
  if (!role) return [];
  const allowed: AgentScope[] = role === 'editor' ? ['read', 'capture', 'edit'] : ['read'];
  const keys = new Set(agent.tokens.filter((t) => isActive(t, now)).flatMap((t) => t.scopes));
  return allowed.filter((s) => keys.has(s));
}

/** "a", "a and b", "a, b and c". */
export function listWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const CAUSE_WORDS: Record<Exclude<ReviewCause, null>, string> = {
  space: 'set on the space',
  agent: 'set on this agent',
  both: 'set on the space and this agent',
};

/** "changes go live without review." or "changes wait for review (set on …)." */
export function causeSentence(cause: ReviewCause): string {
  return cause === null ? 'changes go live without review.' : `changes wait for review (${CAUSE_WORDS[cause]}).`;
}

/** The newest active key, or null. */
export function newestActiveKey(agent: Agent, now: Date): Agent['tokens'][number] | null {
  return agent.tokens.filter((t) => isActive(t, now)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

const dayMonthYear = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The panel's summary: one sentence per granted space (what it can do there and what holds its changes), then the key line. */
export function summaryLines(agent: Agent, now: Date = new Date()): string[] {
  const lines = agent.grants.map((g) => {
    const can = spaceAbilities(agent, g.spaceId, now);
    const review = agent.review.find((r) => r.spaceId === g.spaceId);
    const cause = review ? reviewCause(review, agent.alwaysReview) : null;
    const what = can.length > 0 ? `Can ${listWords(can)} ${g.spaceName}` : `${g.role === 'editor' ? 'Editor' : 'Viewer'} on ${g.spaceName}`;
    return `${what} · ${causeSentence(cause)}`;
  });
  if (lines.length === 0) lines.push('No spaces yet: give it access to a space below.');
  const key = newestActiveKey(agent, now);
  lines.push(key ? `Key ‘${key.name}’ ${key.expiresAt ? `expires ${dayMonthYear(key.expiresAt)}` : 'never expires'}.` : 'No active key.');
  return lines;
}

const DAY_MS = 86_400_000;
/** The row warns about a key expiring within this many days. */
export const EXPIRY_WARNING_DAYS = 14;

/** The most recent use of any of the agent's keys. */
export function lastUsedOf(agent: Agent): string | null {
  let latest: string | null = null;
  for (const t of agent.tokens) if (t.lastUsedAt && (latest === null || t.lastUsedAt > latest)) latest = t.lastUsedAt;
  return latest;
}

/**
 * The list row's third line: waiting changes (hidden at zero), last used, refusals today with the latest reason, and,
 * only when there is no waiting count and no refusal, a warning that its newest active key expires within 14 days.
 */
export function rowStatus(
  agent: Agent,
  now: Date = new Date()
): { waiting: string | null; lastUsed: string; refused: string | null; expiry: string | null } {
  const n = agent.waiting.total;
  const waiting = n > 0 ? `${n} ${n === 1 ? 'change' : 'changes'} waiting for review` : null;
  const used = lastUsedOf(agent);
  const ago = used ? relativeTime(used, now) : null;
  // relativeTime gives "2m", "3h", "5d", "just now" or a date: only the short forms take "ago".
  const lastUsed = ago === null ? 'Never used' : `Last used ${/^\d+[mhd]$/.test(ago) ? `${ago} ago` : ago}`;
  const latest = agent.refusals.recent[0];
  const refused = agent.refusals.last24h > 0 ? `Refused ${agent.refusals.last24h}× today${latest ? `: ${latest.reason}` : ''}` : null;
  let expiry: string | null = null;
  const key = newestActiveKey(agent, now);
  if (!waiting && !refused && key?.expiresAt) {
    const days = Math.ceil((new Date(key.expiresAt).getTime() - now.getTime()) / DAY_MS);
    if (days <= EXPIRY_WARNING_DAYS) expiry = `Key expires in ${days} ${days === 1 ? 'day' : 'days'}`;
  }
  return { waiting, lastUsed, refused, expiry };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The Stop and undo box's words for a preview: what it will do, the warning when pages it created go, and the button.
 * `period` is how far back ("the last 7 days"), or null for everything it did.
 */
export function stopConfirmText(name: string, period: string | null, plan: StopPreview): { text: string; warning: string | null; button: string } {
  const parts = [
    plan.captures > 0 && `undoes ${count(plan.captures, 'capture', 'captures')}`,
    plan.created > 0 && `deletes ${count(plan.created, 'page', 'pages')} it created`,
    plan.edited > 0 && `puts back ${count(plan.edited, 'page', 'pages')} it edited`,
    plan.deleted > 0 && `brings back ${count(plan.deleted, 'page', 'pages')} it deleted`,
    plan.moved > 0 && `moves back ${count(plan.moved, 'page', 'pages')} it moved`,
    plan.restored > 0 && `deletes again ${count(plan.restored, 'page', 'pages')} it restored`,
    plan.suggestions > 0 && `withdraws ${count(plan.suggestions, 'waiting change', 'waiting changes')}`,
  ].filter((p): p is string => typeof p === 'string');
  const files = plan.filesNotUndone.length;
  const filesLine =
    files > 0
      ? files === 1
        ? ' 1 file it replaced stays as it is: open it to go back a version.'
        : ` ${files} files it replaced stay as they are: open them to go back a version.`
      : '';
  const keptLine =
    plan.kept > 0 ? ` ${plan.kept === 1 ? '1 page a person changed since stays.' : `${plan.kept} pages a person changed since stay.`}` : '';
  let text: string;
  if (parts.length === 0 && plan.kept === 0 && files === 0) {
    text = `Stop ${name}. It did nothing to undo${period ? ` in ${period}` : ''}.`;
  } else {
    const head = period ? `Stop ${name} and undo what it did in ${period}.` : `Stop ${name} and undo everything it did.`;
    text = `${head}${parts.length > 0 ? ` This ${listWords(parts)}.` : ''}${keptLine}${filesLine}`;
  }
  return {
    text,
    warning: plan.created > 0 ? 'Anything that uses these pages will no longer find them.' : null,
    button: plan.created > 0 ? `Stop and delete ${count(plan.created, 'page', 'pages')}` : 'Stop and undo',
  };
}
