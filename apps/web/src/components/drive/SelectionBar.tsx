import type { ItemAction } from '../../lib/drive.js';
import { CloseIcon } from '../icons.js';

const BUTTON = 'rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-active max-md:min-h-11';

/** What can be done with the rows chosen, in place of the list's heading. */
export function SelectionBar({ count, actions, onAction, onClear }: { count: number; actions: readonly ItemAction[]; onAction: (action: ItemAction) => void; onClear: () => void }) {
  return (
    <div role="toolbar" aria-label="Selected items" className="flex min-h-11 items-center gap-1 rounded-lg bg-accent-soft px-2 text-fg">
      <button type="button" aria-label="Clear the selection" title="Clear the selection (Esc)" className="flex size-8 items-center justify-center rounded-md hover:bg-active max-md:size-11" onClick={onClear}>
        <CloseIcon />
      </button>
      <span className="mr-auto text-sm font-medium">{count} selected</span>
      {actions.includes('move') && (
        <button type="button" className={BUTTON} onClick={() => onAction('move')}>
          Move
        </button>
      )}
      {actions.includes('download') && (
        <button type="button" className={BUTTON} onClick={() => onAction('download')}>
          Download
        </button>
      )}
      {actions.includes('delete') && (
        <button type="button" className={`${BUTTON} text-danger`} onClick={() => onAction('delete')}>
          Delete
        </button>
      )}
    </div>
  );
}
