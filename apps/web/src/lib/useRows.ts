import { useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { moveFocus, NOTHING, selectRange, toggleSelected, type Selection } from './drive.js';

/** Text is being typed, or something over the list has the keys. */
export const isElsewhere = (el: Element | null) => el?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]') != null;

/**
 * Choosing rows of a list and going through them, by mouse, keyboard and finger, the same wherever there is one. A row is
 * an element with `role="row"` and its id in `data-row`; `order` is the ids as they are shown.
 */
export function useRows(order: readonly string[], list: RefObject<HTMLElement | null>, across: () => number = () => 1) {
  const [selection, setSelection] = useState<Selection>(NOTHING);
  const [current, setCurrent] = useState<string | null>(null);
  const rowOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-row="${id}"]`) ?? null;
  const focusRow = (id: string | null) => {
    if (id === null) return;
    setCurrent(id);
    rowOf(id)?.focus({ preventScroll: true });
    rowOf(id)?.scrollIntoView({ block: 'nearest' });
  };
  return {
    selection,
    setSelection,
    setCurrent,
    /** The one row Tab reaches. */
    reachable: current !== null && order.includes(current) ? current : (order[0] ?? null),
    rowOf,
    focusRow,
    toggle: (id: string) => {
      setCurrent(id);
      setSelection(toggleSelected(selection, id));
    },
    /** A click on a row, not on a link or button in it. */
    pick: (e: MouseEvent, id: string) => {
      setCurrent(id);
      if (e.shiftKey) setSelection(selectRange(order, selection, id));
      else if (e.ctrlKey || e.metaKey) setSelection(toggleSelected(selection, id));
      else setSelection({ ids: new Set([id]), anchor: id });
    },
    onFocus: (e: FocusEvent) => {
      const id = e.target.closest<HTMLElement>('[data-row]')?.dataset.row;
      if (id) setCurrent(id);
    },
    /** The keys that choose and move; true when the key was one of them. */
    key: (e: KeyboardEvent): boolean => {
      const target = e.target as Element;
      const id = target.closest<HTMLElement>('[data-row]')?.dataset.row ?? null;
      const mod = e.ctrlKey || e.metaKey;
      const does = (work: () => void) => {
        e.preventDefault();
        work();
        return true;
      };
      if (mod && e.key.toLowerCase() === 'a') return does(() => setSelection({ ids: new Set(order), anchor: id }));
      if (e.key === 'Escape' && selection.ids.size > 0) return does(() => setSelection(NOTHING));
      if (!id || mod || e.altKey) return false;
      if (e.key === ' ' && target.getAttribute('role') === 'row') return does(() => setSelection(toggleSelected(selection, id)));
      const next = moveFocus(order, id, e.key, across());
      if (next === null) return false;
      return does(() => {
        if (e.shiftKey) setSelection(selectRange(order, selection.anchor === null ? { ids: selection.ids, anchor: id } : selection, next));
        focusRow(next);
      });
    },
  };
}
