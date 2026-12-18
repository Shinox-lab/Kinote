import type { Agent } from '@kinote/contracts';
import { rowStatus } from '../../../lib/agents.js';
import { WaitingLink } from './ReviewSection.js';

/**
 * One agent in the list, three lines: name and owner; its spaces with the role; then waiting changes (linked to the
 * filtered Reviews page, the most prominent part), last used, refusals today, or a key about to expire.
 */
export function AgentRow({ agent, active, now, onSelect }: { agent: Agent; active: boolean; now: Date; onSelect: () => void }) {
  const status = rowStatus(agent, now);
  const spacesLine = agent.grants.length > 0 ? agent.grants.map((g) => `${g.spaceName} (${g.role})`).join(', ') : 'No spaces yet';
  return (
    <li className={`border-b border-line last:border-0 ${active ? 'bg-active' : 'hover:bg-hover'} rounded-md`}>
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        onClick={onSelect}
        className="flex w-full flex-col gap-0.5 px-2 pt-3 pb-1 text-left max-md:min-h-11"
      >
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className={`size-1.5 rounded-full ${agent.disabledAt === null ? 'bg-success' : 'bg-muted'}`} aria-hidden="true" />
          <span className="text-sm font-medium text-fg">{agent.name}</span>
          <span className="text-xs text-muted">{agent.owner.name}</span>
          {agent.disabledAt !== null && <span className="text-xs text-muted">· Disabled</span>}
        </span>
        <span className="text-xs text-muted">{spacesLine}</span>
      </button>
      {/* Outside the button: the waiting count is a link of its own. */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-2 pb-3 text-xs">
        <WaitingLink agent={agent} className="text-sm font-medium" />
        <span className="flex flex-wrap gap-x-2 text-muted">
          <span>{status.lastUsed}</span>
          {status.refused && <span className="text-warn-text">· {status.refused}</span>}
          {status.expiry && <span className="text-warn-text">· {status.expiry}</span>}
        </span>
      </div>
    </li>
  );
}
