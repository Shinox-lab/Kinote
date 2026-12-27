import type { DragEvent } from 'react';

/** What a dragged row is, and where it was when all of them were in one place. */
export interface Dragged {
  items: { id: string; title: string }[];
  from: { spaceId: string; parentId: string | null } | null;
}

/** Says the drag is ours. What is in it stays here: a browser does not let a page read a drag before it is let go. */
const DRAG_TYPE = 'application/x-kinote-items';
let current: Dragged | null = null;

/** The rows being dragged now, from this tab; null for files from the computer and anything else. */
export const currentDrag = (): Dragged | null => current;

/** Starts dragging rows, showing the name, or "3 items", by the pointer. */
export function startDrag(e: DragEvent, dragged: Dragged): void {
  current = dragged;
  e.dataTransfer.clearData();
  e.dataTransfer.setData(DRAG_TYPE, '1');
  e.dataTransfer.effectAllowed = 'move';
  const tag = document.createElement('div');
  tag.className = 'drag-tag';
  tag.textContent = dragged.items.length === 1 ? dragged.items[0]!.title : `${dragged.items.length} items`;
  document.body.append(tag);
  e.dataTransfer.setDragImage(tag, -8, -8);
  const over = () => {
    current = null;
    window.removeEventListener('dragend', over, true);
    window.removeEventListener('pointermove', over, true);
  };
  setTimeout(() => {
    tag.remove();
    window.addEventListener('dragend', over, true);
    // The row may be gone before the drag ends, and then nothing says that it did. No pointer moves during a drag.
    window.addEventListener('pointermove', over, true);
  }, 0);
}
