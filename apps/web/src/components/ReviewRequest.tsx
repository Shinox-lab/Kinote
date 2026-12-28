import { useMutation } from '@tanstack/react-query';
import type { ReviewRequestItem } from '@kinote/contracts';
import { api } from '../lib/api.js';
import { useRefresh, useSpaceName } from '../lib/queries.js';
import { requestHeading } from '../lib/review.js';
import { relativeTime } from '../lib/updates.js';
import { Button, ErrorNote } from './ui.js';

/**
 * A change someone without the right to make it asked for, on a page with nothing else waiting: a delete request
 * (Delete accepts it, Keep declines it) or a proposed change (Accept, Decline). Only a person who may decide gets buttons.
 */
export function ReviewRequest({ item, now }: { item: ReviewRequestItem; now: Date }) {
  const refresh = useRefresh();
  const spaceName = useSpaceName();
  const { suggestion: s, document: doc } = item;
  const decide = useMutation({
    mutationFn: (accept: boolean) => (accept ? api.acceptSuggestion(s.id) : api.declineSuggestion(s.id)),
    onSuccess: () => {
      void refresh('reviews');
      void refresh('pages');
    },
  });
  const isDelete = s.kind === 'archive';
  const who = s.proposedBy?.name ?? 'A capture';

  return (
    <li className="flex flex-col gap-2 rounded-md border border-line px-3 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-sm font-medium text-fg">{requestHeading(item)}</span>
        <span className="text-xs text-muted">
          {spaceName(doc)} · {relativeTime(s.createdAt, now)}
        </span>
      </div>
      <p className="text-sm text-muted">
        Asked by {who}: <span className="text-fg">{s.reason}</span>
      </p>
      {!isDelete && s.proposedMarkdown && (
        <blockquote className="border-l-2 border-line pl-3 text-sm whitespace-pre-wrap text-fg">{s.proposedMarkdown}</blockquote>
      )}
      {item.canDecide && (
        <div className="flex flex-wrap gap-2">
          <Button variant={isDelete ? 'danger' : 'primary'} disabled={decide.isPending} onClick={() => decide.mutate(true)}>
            {isDelete ? 'Delete' : 'Accept'}
          </Button>
          <Button variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate(false)}>
            {isDelete ? 'Keep' : 'Decline'}
          </Button>
        </div>
      )}
      <ErrorNote error={decide.error} />
    </li>
  );
}
