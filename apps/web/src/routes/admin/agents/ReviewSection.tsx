import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import type { Agent } from '@kinote/contracts';
import { causeSentence, REVIEW_SWITCH, reviewCause } from '../../../lib/agents.js';
import { useWorkspace } from '../../../lib/queries.js';
import { Checkbox } from '../../../components/ui.js';

/** "17 changes waiting for review · View": the count links to the Reviews page filtered to this agent. Nothing at zero. */
export function WaitingLink({ agent, className = '' }: { agent: Agent; className?: string }) {
  const { tenant } = useWorkspace();
  const n = agent.waiting.total;
  if (n === 0) return null;
  return (
    <span className={`text-review-text ${className}`}>
      {n} {n === 1 ? 'change' : 'changes'} waiting for review ·{' '}
      <Link
        to="/w/$tenantSlug/reviews"
        params={{ tenantSlug: tenant.slug }}
        search={{ agent: agent.id }}
        className="font-medium underline"
        aria-label={`View ${n} ${n === 1 ? 'change' : 'changes'} from ${agent.name} waiting for review`}
      >
        View
      </Link>
    </span>
  );
}

/**
 * The Review section: the agent's switch, then for each granted space whether its changes wait and why, with the
 * space's own setting named and a link to change it. The "Approve in your AI client" switch stays here.
 */
export function ReviewSection({
  agent,
  pending,
  onChange,
}: {
  agent: Agent;
  pending: boolean;
  onChange: (body: { always_review?: boolean; approve_in_client?: boolean }, onError: () => void) => void;
}) {
  const { tenant } = useWorkspace();
  // Shown at once when ticked; the saved value takes over when the agent is loaded again.
  const [alwaysReview, setAlwaysReview] = useState(agent.alwaysReview);
  useEffect(() => setAlwaysReview(agent.alwaysReview), [agent.alwaysReview]);
  const [approveInClient, setApproveInClient] = useState(agent.approveInClient);
  useEffect(() => setApproveInClient(agent.approveInClient), [agent.approveInClient]);
  // The per-space lines follow the switch as shown, not only as saved.
  const shown = { ...agent, alwaysReview };

  return (
    <section aria-label="Review" className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Review</h3>
      <Checkbox
        label={REVIEW_SWITCH.label}
        hint={REVIEW_SWITCH.hint}
        checked={alwaysReview}
        disabled={pending}
        onChange={(checked) => {
          setAlwaysReview(checked);
          onChange({ always_review: checked }, () => setAlwaysReview(agent.alwaysReview));
        }}
      />
      {agent.review.length > 0 && (
        <ul aria-label={`Review in each space for ${agent.name}`} className="flex flex-col gap-1 text-xs">
          {agent.review.map((r) => {
            const changesWait = r.spaceRequiresReview || alwaysReview;
            const cause = reviewCause({ spaceRequiresReview: r.spaceRequiresReview, changesWait }, shown.alwaysReview);
            return (
              <li key={r.spaceId} className="flex flex-wrap gap-x-2">
                <span className={cause === null ? 'text-muted' : 'text-review-text'}>
                  {r.spaceName}: {causeSentence(cause)}
                </span>
                <span className="text-muted">
                  {r.spaceName} {r.spaceRequiresReview ? 'requires review' : "doesn't require review"} ·{' '}
                  <Link to="/w/$tenantSlug/admin/spaces" params={{ tenantSlug: tenant.slug }} className="underline">
                    change
                  </Link>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Checkbox
        label="Approve in your AI client"
        hint="Your AI client's review panel can approve and reject this agent's changes. Turn off to decide only in Kinote."
        checked={approveInClient}
        disabled={pending}
        onChange={(checked) => {
          setApproveInClient(checked);
          onChange({ approve_in_client: checked }, () => setApproveInClient(agent.approveInClient));
        }}
      />
    </section>
  );
}
