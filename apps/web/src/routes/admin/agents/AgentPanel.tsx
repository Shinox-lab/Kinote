import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Agent, AgentScope, AgentToken, SpaceResponse } from '@kinote/contracts';
import { api, errorMessage } from '../../../lib/api.js';
import { useRefresh } from '../../../lib/queries.js';
import { useReportUnsaved, type OnUnsaved } from '../../../lib/useSettingsPane.js';
import {
  lastUsedOf,
  listWords,
  newestActiveKey,
  OFFERED_SCOPES,
  spaceAbilities,
  summaryLines,
  writesHaveNowhereToGo,
} from '../../../lib/agents.js';
import { lastUsedLabel, tokenState } from '../../../lib/sources.js';
import { day } from '../../../lib/when.js';
import { When } from '../../../components/When.js';
import { useToast } from '../../../components/ui/toast.js';
import { Button, Checkbox, ErrorNote, SelectField, TextField } from '../../../components/ui.js';
import { ReviewSection, WaitingLink } from './ReviewSection.js';
import { StopAgent } from './StopAgent.js';

const DEFAULT_DAILY_AI = 100;

/** Why a key was last turned away at sign-in, in words. */
const KEY_REFUSAL_WORDS: Record<NonNullable<AgentToken['lastRefusedReason']>, string> = {
  expired: 'key expired',
  revoked: 'key revoked',
  agent_disabled: 'agent disabled',
  owner_left: 'owner left the workspace',
};

const SCOPE_LABELS: Record<AgentScope, { label: string; hint: string }> = {
  read: { label: 'Read', hint: 'Browse, search, read pages, see what relates, ask questions, in the spaces above.' },
  capture: { label: 'Capture', hint: 'File notes and facts through routing, with a receipt and Undo. Needs Editor access to a space above.' },
  edit: { label: 'Edit', hint: 'Fix exact words, add blocks and set fields on pages it has read. Removals, and blocks a person just edited, become suggestions. Needs Editor access to a space above.' },
};

/** Spaces an agent may be granted: not the Inbox and not archived. */
export const grantable = (spaces: readonly SpaceResponse[]) => spaces.filter((s) => s.kind !== 'inbox' && s.archivedAt === null);

/** Under a granted space: the role, then what its keys let it do there and what they don't. */
export function abilityLine(agent: Agent, spaceId: string, now: Date): string | null {
  const role = agent.grants.find((g) => g.spaceId === spaceId)?.role;
  if (!role) return null;
  const allowed: AgentScope[] = role === 'editor' ? ['read', 'capture', 'edit'] : ['read'];
  const can = spaceAbilities(agent, spaceId, now);
  const roleWord = role === 'editor' ? 'Editor' : 'Viewer';
  if (newestActiveKey(agent, now) === null) return `${roleWord} · no active key`;
  const missing = allowed.filter((s) => !can.includes(s));
  const canWords = can.length > 0 ? `its key can ${listWords(can)}` : 'its key can do nothing here';
  return `${roleWord} · ${canWords}${missing.length > 0 ? `; ${listWords(missing)} ${missing.length === 1 ? "isn't" : "aren't"} allowed on its key` : ''}`;
}

function GrantRow({ agent, space, now }: { agent: Agent; space: SpaceResponse; now: Date }) {
  const refresh = useRefresh();
  const toast = useToast();
  const current = agent.grants.find((g) => g.spaceId === space.id)?.role ?? 'none';
  const change = useMutation({
    mutationFn: (role: 'none' | 'viewer' | 'editor') =>
      role === 'none'
        ? api.deleteGrant(space.id, 'agent', agent.id)
        : api.upsertGrant(space.id, { principal_type: 'agent', principal_id: agent.id, role }),
    // Said once the form knows it too, so that leaving right after does not ask.
    onSuccess: async () => {
      await refresh('agents');
      toast.show({ text: 'Saved' });
    },
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-1.5 text-sm">
      <span>{space.name}</span>
      <div className="w-36">
        <SelectField
          compact
          label={`Access to ${space.name}`}
          value={current}
          disabled={change.isPending}
          options={[
            { value: 'none', label: 'None' },
            { value: 'viewer', label: 'Viewer' },
            { value: 'editor', label: 'Editor' },
          ]}
          onChange={(role) => change.mutate(role)}
        />
      </div>
      {abilityLine(agent, space.id, now) && <span className="w-full text-xs text-muted">{abilityLine(agent, space.id, now)}</span>}
      <ErrorNote error={change.error} />
    </li>
  );
}

function TokenRow({ agent, token, now }: { agent: Agent; token: AgentToken; now: Date }) {
  const refresh = useRefresh();
  const [confirming, setConfirming] = useState(false);
  const revoke = useMutation({
    mutationFn: () => api.revokeAgentToken(agent.id, token.id),
    onSuccess: () => {
      setConfirming(false);
      return refresh('agents');
    },
  });
  const state = tokenState(token, now);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
      <span className="min-w-32 font-medium">{token.name}</span>
      <span className="font-mono text-xs text-muted">{token.prefix}…</span>
      <span className="text-muted">{token.scopes.join(', ')}</span>
      <span className="text-muted">Created <When iso={token.createdAt} inText /></span>
      <span className="text-muted">{lastUsedLabel(token, now)}</span>
      <span className="text-muted">{token.expiresAt ? `Expires ${day(token.expiresAt)}` : 'Never expires'}</span>
      <span
        className={`rounded-full px-2 py-0.5 text-xs ${state === 'active' ? 'bg-success-bg text-success' : 'bg-hover text-muted'}`}
        aria-label={`Token ${token.name} is ${state}`}
      >
        {state === 'active' ? 'Active' : state === 'revoked' ? 'Revoked' : 'Expired'}
      </span>
      {state === 'active' &&
        (confirming ? (
          <span className="flex items-center gap-2">
            <Button variant="danger" onClick={() => revoke.mutate()} disabled={revoke.isPending} aria-label={`Confirm revoking ${token.name}`}>
              Revoke now
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </span>
        ) : (
          <Button variant="secondary" onClick={() => setConfirming(true)} aria-label={`Revoke ${token.name}`}>
            Revoke
          </Button>
        ))}
      {token.lastRefusedAt && token.lastRefusedReason && (
        <span className="w-full text-xs text-warn-text">
          Last refused <When iso={token.lastRefusedAt} inText />: {KEY_REFUSAL_WORDS[token.lastRefusedReason]}
        </span>
      )}
      <ErrorNote error={revoke.error} />
    </li>
  );
}

/** Capture or Edit is allowed but the agent can edit no space: captures would be refused, edits only suggested. */
function NowhereToWrite({ capture, edit }: { capture: boolean; edit: boolean }) {
  if (!capture && !edit) return null;
  const what =
    capture && edit
      ? 'its captures would be refused and its edits would only be suggestions'
      : capture
        ? 'its captures would be refused'
        : 'its edits would only be suggestions';
  return (
    <p role="note" className="rounded-md border border-line bg-review-bg px-3 py-2 text-xs text-review-text">
      It can't edit any space yet, so {what}. Give it Editor access to a space above.
    </p>
  );
}

function NewTokenForm({ agent, onIssued }: { agent: Agent; onIssued: (token: string, expiresAt: string | null) => void }) {
  const refresh = useRefresh();
  const [name, setName] = useState('');
  const [days, setDays] = useState('90');
  const [scopes, setScopes] = useState<AgentScope[]>(['read']);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  // Not a mutation: its result would sit in the query cache with the secret in it.
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const expires = days.trim() === '' ? undefined : Number(days);
      const out = await api.issueAgentToken(agent.id, {
        name: name.trim(),
        scopes,
        ...(expires !== undefined && Number.isInteger(expires) && expires > 0 ? { expires_in_days: expires } : {}),
      });
      setName('');
      void refresh('agents');
      onIssued(out.token, out.info.expiresAt);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-48 flex-1">
          <TextField label="Token name" value={name} onChange={setName} required hint="Where it is used, e.g. “Claude Code on my laptop”." />
        </div>
        <div className="w-40">
          <TextField label="Expires in days" value={days} onChange={setDays} pattern="[0-9]*" hint="1 to 365." />
        </div>
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">What the new token can do</legend>
        <p className="mb-1 text-xs text-muted">
          Applies to the token you make with New token. A token's access can't change later: to give a client more, make a new token
          (or reconnect it) and revoke the old one.
        </p>
        {OFFERED_SCOPES.map((scope) => (
          <Checkbox
            key={scope}
            label={SCOPE_LABELS[scope].label}
            hint={SCOPE_LABELS[scope].hint}
            checked={scopes.includes(scope)}
            onChange={(on) => setScopes((s) => (on ? [...s, scope] : s.filter((x) => x !== scope)))}
          />
        ))}
      </fieldset>
      <NowhereToWrite {...writesHaveNowhereToGo(agent, scopes)} />
      <div>
        <Button type="submit" disabled={busy || name.trim() === '' || scopes.length === 0}>
          New token
        </Button>
      </div>
      {error !== null && <p role="alert" className="w-full text-sm text-danger">{errorMessage(error)}</p>}
    </form>
  );
}

/**
 * The selected agent, top to bottom: header, summary, spaces, review, connect, refused calls, danger zone.
 */
export function AgentPanel({
  agent,
  spaces,
  onUnsaved,
  onIssued,
}: {
  agent: Agent;
  spaces: readonly SpaceResponse[];
  onUnsaved: OnUnsaved;
  onIssued: (agent: Agent, token: string, expiresAt: string | null) => void;
}) {
  const refresh = useRefresh();
  const [name, setName] = useState(agent.name);
  const toast = useToast();
  const [limit, setLimit] = useState(agent.dailyAiLimit === null ? '' : String(agent.dailyAiLimit));
  const update = useMutation({
    mutationFn: (body: Parameters<typeof api.updateAgent>[1]) => api.updateAgent(agent.id, body),
    // Said once the form knows it too, so that leaving right after does not ask.
    onSuccess: async () => {
      await refresh('agents');
      toast.show({ text: 'Saved' });
    },
  });
  const now = new Date();
  const limitValue = limit.trim() === '' ? null : Number(limit);
  const dirty = name.trim() !== agent.name || limitValue !== agent.dailyAiLimit;
  useReportUnsaved(dirty, onUnsaved);
  const lastUsed = lastUsedOf(agent);
  const hasKey = newestActiveKey(agent, now) !== null;

  return (
    <section aria-label={`Agent ${agent.name}`} className="flex flex-col gap-5">
      {/* 1. Header */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 className="text-base font-semibold">{agent.name}</h2>
          <span className={`rounded-full px-2 py-0.5 text-xs ${agent.disabledAt === null ? 'bg-success-bg text-success' : 'bg-hover text-muted'}`}>
            {agent.disabledAt === null ? 'Active' : 'Disabled'}
          </span>
          <span className="text-sm text-muted">
            Owner {agent.owner.name}
            {agent.owner.role === null && <span className="text-warn-text"> (no longer in this workspace: its keys cannot sign in)</span>} ·{' '}
            {lastUsed ? <>Last used <When iso={lastUsed} inText /></> : 'Never used'}
          </span>
        </div>
        <form
          className="flex flex-wrap items-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            update.mutate({
              ...(name.trim() !== agent.name ? { name: name.trim() } : {}),
              ...(limitValue !== agent.dailyAiLimit ? { daily_ai_limit: limitValue } : {}),
            });
          }}
        >
          <div className="min-w-40 flex-1">
            <TextField label="Name" value={name} onChange={setName} required />
          </div>
          <div className="w-28">
            <TextField label="AI actions a day" value={limit} onChange={setLimit} pattern="[0-9]*" hint={`Empty: ${DEFAULT_DAILY_AI}.`} />
          </div>
          <Button type="submit" variant="secondary" className="mt-6" disabled={!dirty || update.isPending || name.trim() === ''}>
            Save
          </Button>
        </form>
      </div>

      {/* 2. Summary: the result and its cause, per space, then the key */}
      <div aria-label={`Summary of ${agent.name}`} role="group" className="flex flex-col gap-1 rounded-md border border-line bg-hover px-3 py-2 text-sm">
        {summaryLines(agent, now).map((line) => (
          <p key={line} className={line === 'No active key.' ? 'text-warn-text' : undefined}>
            {line}
          </p>
        ))}
        <WaitingLink agent={agent} className="text-sm" />
      </div>

      {/* 3. Spaces */}
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">Spaces</h3>
        <p className="text-xs text-muted">
          Viewer: it can read the space. Editor: it can also capture and edit there. Its keys then say which of these it may use. It never
          reaches more than its owner can.
        </p>
        <ul aria-label={`Spaces of ${agent.name}`} className="divide-y divide-line">
          {grantable(spaces).map((space) => (
            <GrantRow key={space.id} agent={agent} space={space} now={now} />
          ))}
        </ul>
      </div>

      {/* 4. Review */}
      <ReviewSection agent={agent} pending={update.isPending} onChange={(body, onError) => update.mutate(body, { onError })} />

      {/* 5. Connect */}
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Connect</h3>
        <NowhereToWrite {...writesHaveNowhereToGo(agent)} />
        {agent.tokens.length === 0 ? (
          <p className="text-sm text-muted">No keys yet. An app needs one to connect.</p>
        ) : (
          <ul aria-label={`Tokens of ${agent.name}`} className="divide-y divide-line">
            {agent.tokens.map((t) => (
              <TokenRow key={t.id} agent={agent} token={t} now={now} />
            ))}
          </ul>
        )}
        {!hasKey && agent.tokens.length > 0 && <p className="text-sm text-warn-text">No active key: make a new one to connect again.</p>}
        <NewTokenForm agent={agent} onIssued={(token, expiresAt) => onIssued(agent, token, expiresAt)} />
      </div>

      {/* 6. Refused calls, in the last 24 hours */}
      {agent.refusals.recent.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Refused calls</h3>
          <p className="text-xs text-muted">
            {agent.refusals.last24h} in the last 24 hours{agent.refusals.last24h > agent.refusals.recent.length ? '; the latest five:' : ':'}
          </p>
          <ul aria-label={`Refused calls of ${agent.name}`} className="divide-y divide-line text-sm">
            {agent.refusals.recent.map((r, i) => (
              <li key={`${r.at}-${i}`} className="flex flex-wrap gap-x-3 py-1.5">
                <When iso={r.at} className="w-24 text-muted" />
                <span className="w-36 font-mono text-xs">{r.source === 'sign_in' ? 'sign-in' : (r.tool ?? 'tool')}</span>
                <span className="min-w-0 flex-1 text-warn-text">{r.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 7. Danger zone */}
      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <h3 className="text-sm font-semibold text-danger">Danger zone</h3>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" disabled={update.isPending} onClick={() => update.mutate({ disabled: agent.disabledAt === null })}>
            {agent.disabledAt === null ? 'Disable agent' : 'Enable agent'}
          </Button>
          {agent.disabledAt !== null && <span className="text-sm text-muted">A disabled agent's keys cannot sign in.</span>}
        </div>
        <StopAgent agent={agent} />
      </div>
      <ErrorNote error={update.error} />
    </section>
  );
}
