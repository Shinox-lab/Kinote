import { useState, type ReactNode } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { ConfirmDialog } from '../components/ui/ConfirmDialog.js';

interface Where {
  pathname: string;
  search: object;
}

/**
 * Asks before someone leaves with something unsaved, by a link, Back or closing the browser (which has words of its own).
 * `question` belongs on the screen; `leave` does something else that would lose it, such as opening another item beside a
 * list, once that is all right. `lost` is what goes: "What you changed in the spreadsheet is lost." `stays` tells a move
 * that keeps the screen, such as opening its panel, from one that leaves it.
 */
export function useUnsaved(dirty: boolean, lost: string, stays?: (from: Where, to: Where) => boolean): { question: ReactNode; leave: (then: () => void) => void } {
  const { status, proceed, reset } = useBlocker({ shouldBlockFn: ({ current, next }) => dirty && !stays?.(current, next), enableBeforeUnload: () => dirty, withResolver: true });
  const [then, setThen] = useState<(() => void) | null>(null);
  const leave = (next: () => void) => (dirty ? setThen(() => next) : next());
  const blocked = status === 'blocked';
  const question =
    blocked || then ? (
      <ConfirmDialog title="Leave without saving?" label="Leave without saving" run={async () => (blocked ? proceed() : then?.())} onClose={() => (blocked ? reset() : setThen(null))}>
        {lost}
      </ConfirmDialog>
    ) : null;
  return { question, leave };
}
