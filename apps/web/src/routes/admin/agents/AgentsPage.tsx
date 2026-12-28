import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Agent } from '@kinote/contracts';
import { api } from '../../../lib/api.js';
import { useAgentSettings, useAgents, useRefresh, useSpaces, useWorkspace } from '../../../lib/queries.js';
import { ADD_AGENT_NOTE } from '../../../lib/agents.js';
import { useReportUnsaved, useSettingsPane, type OnUnsaved } from '../../../lib/useSettingsPane.js';
import { AgentTokenModal, type ConnectionFacts } from '../../../components/AgentTokenModal.js';
import { Button, Checkbox, ErrorNote, Loading, TextField } from '../../../components/ui.js';
import { useToast } from '../../../components/ui/toast.js';
import { AgentPanel } from './AgentPanel.js';
import { AgentRow } from './AgentRow.js';

function CreateAgentForm({ onCreated, onUnsaved }: { onCreated: (agent: Agent) => void; onUnsaved: OnUnsaved }) {
  const refresh = useRefresh();
  const [name, setName] = useState('');
  useReportUnsaved(name.trim() !== '', onUnsaved);
  const create = useMutation({
    mutationFn: () => api.createAgent({ name: name.trim() }),
    onSuccess: (agent) => {
      setName('');
      void refresh('agents');
      onCreated(agent);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-fg">Add an agent</h2>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <TextField label="Agent name" value={name} onChange={setName} required hint="It belongs to you and never reaches more than you can." />
        </div>
        <Button type="submit" disabled={create.isPending || name.trim() === ''}>
          Add agent
        </Button>
      </div>
      <p className="text-xs text-muted">{ADD_AGENT_NOTE}</p>
      <ErrorNote error={create.error} />
    </form>
  );
}

/** The workspace's switch for agents answering routing questions themselves. */
function AgentSettingsForm() {
  const { data } = useAgentSettings();
  const toast = useToast();
  const refresh = useRefresh();
  const [mayAnswer, setMayAnswer] = useState<boolean | null>(null);
  useEffect(() => setMayAnswer(data?.agentsMayAnswer ?? null), [data?.agentsMayAnswer]);
  const save = useMutation({
    mutationFn: (agentsMayAnswer: boolean) => api.updateAgentSettings({ agents_may_answer: agentsMayAnswer }),
    onSuccess: () => {
      toast.show({ text: 'Saved' });
      return refresh('agents', 'settings');
    },
    onError: () => setMayAnswer(data?.agentsMayAnswer ?? null),
  });
  if (!data || mayAnswer === null) return null;
  return (
    <section aria-label="Routing questions" className="flex flex-col gap-1 rounded-md border border-line p-3">
      <h2 className="text-sm font-semibold">Routing questions</h2>
      <p className="text-xs text-muted">
        When routing can't tell where a fact belongs, it asks, for example "Which Acme: Acme Corp or Acme Labs?". By
        default the question goes to the agent's owner on their Capture page, because Kinote can't tell an agent that
        asked its user from one that guessed.
      </p>
      <Checkbox
        label="Agents may answer routing questions"
        hint="Turn on only if your agents check with a person before they answer."
        checked={mayAnswer}
        disabled={save.isPending}
        onChange={(checked) => {
          setMayAnswer(checked);
          save.mutate(checked);
        }}
      />
      <ErrorNote error={save.error} />
    </section>
  );
}

/** `/w/$tenantSlug/admin/agents`: rows of agents, and the selected agent's grants and tokens in a docked pane. */
export function AgentsPage() {
  const { data: agents, error, isPending } = useAgents();
  const { data: spaces = [] } = useSpaces();
  const { current, creating, choose, create, made, onUnsaved, question, beside } = useSettingsPane(agents);
  // The one-time token, held only while its dialog is open.
  const [issued, setIssued] = useState<{ agentName: string; token: string; connection: ConnectionFacts } | null>(null);
  const { tenant } = useWorkspace();
  const now = new Date();

  return (
    <div className="flex flex-col gap-4">
      {question}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">
          {agents?.length ?? 0} {agents?.length === 1 ? 'agent' : 'agents'}
        </p>
        <Button onClick={create} disabled={creating}>
          Add agent
        </Button>
      </div>
      <p className="text-xs text-muted">
        An agent is an AI tool, such as Claude Code, that reads this wiki over MCP with its own token, and can file what it learns through Capture, within the spaces you grant it. Members can also connect a client by signing in from it; that adds an agent owned by them here, read-only unless they also allow it to file captures.
      </p>
      <AgentSettingsForm />
      <ErrorNote error={error} />
      {isPending ? (
        <Loading what="agents" />
      ) : (
        <div className="grid gap-5 min-[1200px]:grid-cols-[minmax(0,1fr)_440px] min-[1200px]:items-start">
          <ul aria-label="Agents" className="flex flex-col">
            {agents?.length === 0 && !creating && <li className="py-2 text-sm text-muted">No agents yet.</li>}
            {agents?.map((agent) => (
              <AgentRow
                key={agent.id}
                agent={agent}
                active={agent.id === current?.id}
                now={now}
                onSelect={() => choose(agent.id)}
              />
            ))}
          </ul>

          {beside(
            creating ? 'Add an agent' : 'Agent settings',
            creating ? (
              <CreateAgentForm
                onUnsaved={onUnsaved}
                onCreated={(agent) => made(agent.id)}
              />
            ) : current ? (
              <AgentPanel key={current.id} agent={current} spaces={spaces} onUnsaved={onUnsaved} onIssued={(agent, token, expiresAt) =>
                  setIssued({
                    agentName: agent.name,
                    token,
                    connection: {
                      workspace: tenant.slug,
                      spaces: agent.grants.map((g) => ({ id: g.spaceId, name: g.spaceName, role: g.role })),
                      expiresAt,
                    },
                  })
                }
              />
            ) : null
          )}
        </div>
      )}
      {issued && <AgentTokenModal agentName={issued.agentName} token={issued.token} connection={issued.connection} onClose={() => setIssued(null)} />}
    </div>
  );
}
