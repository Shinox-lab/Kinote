import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useFocusTrap } from './useFocusTrap.js';
import { useMediaQuery } from './useMediaQuery.js';
import { useUnsaved } from './useUnsaved.js';

/** Told by a settings form whether it holds text that is not saved. */
export type OnUnsaved = (unsaved: boolean) => void;

export function useReportUnsaved(unsaved: boolean, onUnsaved: OnUnsaved): void {
  useEffect(() => {
    onUnsaved(unsaved);
    return () => onUnsaved(false);
  }, [unsaved, onUnsaved]);
}

/**
 * A list of settings with the chosen one, or a form for a new one, beside it; on a smaller screen over it. Whatever would
 * lose text that is not saved asks first.
 */
export function useSettingsPane<T extends { id: string }>(items: readonly T[] | undefined) {
  const [open, setOpen] = useState<{ id: string } | 'new' | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const { question, leave } = useUnsaved(unsaved, 'What you typed here is lost.');
  const wide = useMediaQuery('(min-width: 1200px)');
  const pane = useRef<HTMLDivElement>(null);
  const creating = open === 'new';
  const current = open && open !== 'new' ? (items?.find((i) => i.id === open.id) ?? null) : null;
  const isOpen = creating || current !== null;
  const close = () => leave(() => setOpen(null));

  useFocusTrap(pane, !wide && isOpen, close);
  useEffect(() => {
    if (wide || !isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [wide, isOpen]);

  const beside = (label: string, content: ReactNode) =>
    isOpen && (
      <div
        ref={pane}
        role={wide ? undefined : 'dialog'}
        aria-modal={wide ? undefined : 'true'}
        aria-label={label}
        tabIndex={-1}
        className="fixed inset-0 z-30 overflow-y-auto bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] outline-none min-[1200px]:static min-[1200px]:z-auto min-[1200px]:rounded-lg min-[1200px]:border min-[1200px]:border-line min-[1200px]:p-4"
      >
        <button type="button" onClick={close} className="mb-3 rounded-md px-1 py-1 text-xs font-medium text-accent-text hover:underline min-[1200px]:hidden">
          Close
        </button>
        {content}
      </div>
    );

  return {
    current,
    creating,
    /** Opens the item, asking first when something would be lost. */
    choose: (id: string) => (current?.id === id ? undefined : leave(() => setOpen({ id }))),
    create: () => leave(() => setOpen('new')),
    /** Goes from the form for a new one to what it made. */
    made: (id: string) => setOpen({ id }),
    onUnsaved: setUnsaved,
    question,
    beside,
  };
}
