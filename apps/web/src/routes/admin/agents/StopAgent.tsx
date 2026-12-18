import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { Agent, StopAgentResponse } from '@kinote/contracts';
import { api } from '../../../lib/api.js';
import { listWords, stopConfirmText } from '../../../lib/agents.js';
import { useRefresh } from '../../../lib/queries.js';
import { Button, ErrorNote, SelectField } from '../../../components/ui.js';

const STOP_SINCE = [
  { label: 'the last hour', ms: 3_600_000 },
  { label: 'the last 24 hours', ms: 86_400_000 },
  { label: 'the last 7 days', ms: 7 * 86_400_000 },
  { label: 'everything it did', ms: null },
] as const;

const sinceOf = (index: number) => {
  const choice = STOP_SINCE[index]!;
  return (choice.ms === null ? new Date(0) : new Date(Date.now() - choice.ms)).toISOString();
};

/** The result line, from what the stop actually did. */
export function stopResultText(r: StopAgentResponse): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const did = [
    r.undone > 0 && `${n(r.undone, 'change', 'changes')} undone from ${n(r.captures, 'capture', 'captures')}`,
    r.created > 0 && `${n(r.created, 'page', 'pages')} deleted`,
    r.edited > 0 && `${n(r.edited, 'page', 'pages')} put back`,
    r.deleted > 0 && `${n(r.deleted, 'page', 'pages')} brought back`,
    r.moved > 0 && `${n(r.moved, 'page', 'pages')} moved back`,
    r.restored > 0 && `${n(r.restored, 'page', 'pages')} deleted again`,
    r.suggestions > 0 && `${n(r.suggestions, 'waiting change', 'waiting changes')} withdrawn`,
  ].filter((p): p is string => typeof p === 'string');
  const kept = r.changedSince + r.kept;
  return `Stopped.${did.length > 0 ? ` ${listWords(did)}.` : ' Nothing to undo.'}${kept > 0 ? ` ${n(kept, 'change was', 'changes were')} left because someone changed them since.` : ''}`;
}

/**
 * Danger zone's "Stop and undo": choose how far back, read what it will do (the preview), then stop. It disables the
 * agent and reverses what it did since then; what someone changed since stays.
 */
export function StopAgent({ agent }: { agent: Agent }) {
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(0);
  // Fixed when chosen, so the preview and the stop cover the same time.
  const [since, setSince] = useState(() => sinceOf(0));
  const [result, setResult] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ['agents', agent.id, 'stop-preview', since],
    queryFn: () => api.stopPreview(agent.id, since),
    enabled: open,
    staleTime: 0,
  });
  const stop = useMutation({
    mutationFn: () => api.stopAgent(agent.id, since),
    onSuccess: (r) => {
      setOpen(false);
      setResult(stopResultText(r));
      void refresh('agents');
      void refresh('captures');
      void refresh('reviews');
    },
  });
  const period = STOP_SINCE[choice]!.ms === null ? null : STOP_SINCE[choice]!.label;
  const words = preview.data ? stopConfirmText(agent.name, period, preview.data) : null;

  return (
    <div className="flex flex-col gap-2">
      {open ? (
        <div className="flex flex-col gap-3 rounded-md border border-danger p-3">
          <div className="w-56">
            <SelectField
              label="Undo what it did in"
              value={String(choice)}
              onChange={(v) => {
                setChoice(Number(v));
                setSince(sinceOf(Number(v)));
              }}
              options={STOP_SINCE.map((o, i) => ({ value: String(i), label: o.label }))}
            />
          </div>
          {preview.isPending ? (
            <p className="text-sm text-muted">Working out what it would undo…</p>
          ) : words ? (
            <div role="status" className="flex flex-col gap-1 text-sm">
              <p>{words.text}</p>
              {words.warning && <p className="font-medium text-danger">{words.warning}</p>}
            </div>
          ) : null}
          <ErrorNote error={preview.error} />
          <div className="flex flex-wrap gap-3">
            <Button variant="danger" disabled={stop.isPending || !words} onClick={() => stop.mutate()}>
              {words?.button ?? 'Stop and undo'}
            </Button>
            <Button variant="secondary" disabled={stop.isPending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            setSince(sinceOf(choice));
            setResult(null);
            setOpen(true);
          }}
        >
          Stop and undo…
        </Button>
      )}
      {result && (
        <p role="status" className="text-sm text-muted">
          {result}
        </p>
      )}
      <ErrorNote error={stop.error} />
    </div>
  );
}
