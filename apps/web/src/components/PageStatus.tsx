import type { Ref } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { PageDetails } from '@kinote/contracts';
import { api, errorMessage } from '../lib/api.js';
import type { State } from '../lib/states.js';
import type { PageControls } from '../lib/wiki.js';
import { NextStep, StateLine } from './State.js';
import { useToast } from './ui/toast.js';

/** How the page stands, and the one next step: send it for review, try again, or review it. */
export function PageStatus({
  page,
  state,
  controls,
  canReview,
  tenantSlug,
  onChanged,
  ref,
}: {
  page: PageDetails;
  state: State | null;
  controls: PageControls;
  canReview: boolean;
  tenantSlug: string;
  onChanged: () => void;
  ref?: Ref<HTMLSpanElement>;
}) {
  const toast = useToast();
  const onError = (err: unknown) => toast.show({ text: errorMessage(err), bad: true });
  const send = useMutation({ mutationFn: () => api.snapshot(page.id), onError, onSettled: onChanged });
  const retry = useMutation({ mutationFn: (versionId: string) => api.retryVersion(versionId), onError, onSettled: onChanged });
  const latest = page.latestVersion;
  return (
    <StateLine state={state} label="Page status" ref={ref}>
      {state?.next === 'send' && controls.send && <NextStep label="Send for review" busy={send.isPending} onClick={() => send.mutate()} />}
      {state?.next === 'tryAgain' && controls.retry && latest && <NextStep label="Try again" busy={retry.isPending} onClick={() => retry.mutate(latest.id)} />}
      {latest?.status === 'pending_review' && canReview && (
        <Link to="/w/$tenantSlug/reviews" params={{ tenantSlug }} className="inline-flex items-center font-medium text-accent-text hover:underline max-md:min-h-11">
          Review
        </Link>
      )}
    </StateLine>
  );
}
