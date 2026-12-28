import type { ReactNode, Ref } from 'react';
import { stateText, type State } from '../lib/states.js';

const DOT: Record<State['tone'], string> = {
  fine: 'bg-success',
  wait: 'bg-review-dot',
  bad: 'bg-dot-failed',
  quiet: 'bg-muted',
};

/** How a page or a file stands, in a word, and beside it the one thing to do about it. */
export function StateLine({ state, label, children, ref }: { state: State | null; label: 'Page status' | 'File status'; children?: ReactNode; ref?: Ref<HTMLSpanElement> }) {
  if (!state) return null;
  const text = stateText(state);
  return (
    <span ref={ref} className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span role="status" aria-live="polite" aria-label={`${label}: ${text}`} className="inline-flex min-w-0 items-baseline gap-1.5 text-muted">
        <span aria-hidden="true" className={`size-1.5 shrink-0 self-center rounded-full ${DOT[state.tone]}`} />
        <span className={state.tone === 'bad' ? 'text-danger' : state.tone === 'wait' ? 'text-fg' : ''}>{text}</span>
      </span>
      {children}
    </span>
  );
}

/** The next step beside a state. */
export function NextStep({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="inline-flex h-7 items-center rounded-md bg-accent px-2.5 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50 max-md:h-11"
    >
      {label}
    </button>
  );
}
