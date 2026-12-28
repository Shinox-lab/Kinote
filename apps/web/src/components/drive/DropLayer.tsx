import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { TreeResponse } from '@kinote/contracts';
import { currentDrag } from '../../lib/dragItems.js';
import { canGoInto } from '../../lib/drive.js';
import { namePasted, readDrop } from '../../lib/pickFolder.js';
import { useWorkspace } from '../../lib/queries.js';
import { useContentsActions } from '../../lib/useContentsActions.js';
import { ancestorIds } from '../../lib/wiki.js';
import { useUploads, type UploadTarget } from '../../lib/useUploads.js';

interface Spot {
  label: string;
  /** Where files go; `own` for a place that takes them itself (a page's text), null for one that takes none. */
  target: UploadTarget | 'own' | null;
  /** Something held over it for a moment: a closed branch opens. */
  onWait?: () => void;
}
const SpotsContext = createContext<Map<string, Spot> | null>(null);
const ANYWHERE: Spot = { label: 'Choose where to put it', target: null };

/** Marks an element as a place for files and for dragged rows: spread the result on it. The innermost one under the pointer counts. */
export function useDropSpot(target: UploadTarget | 'own' | null, label: string, onWait?: () => void): { 'data-drop': string } {
  const id = useId();
  const spots = useContext(SpotsContext);
  useEffect(() => {
    spots?.set(id, { target, label, onWait });
  });
  useEffect(() => () => void spots?.delete(id), [spots, id]);
  return { 'data-drop': id };
}

/** Whether a drag carries files, not text or one of our own rows. */
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

/** Held this long over a closed branch, it opens. */
const WAIT_MS = 700;

/**
 * Takes files dropped anywhere in the console, and rows dragged from a list or the sidebar, and says where they will land
 * while they are held over it. Nowhere does a dropped file make the browser leave the page.
 */
export function DropLayer({ children }: { children: ReactNode }) {
  const { add } = useUploads();
  const { move } = useContentsActions();
  const { tenant } = useWorkspace();
  const queryClient = useQueryClient();
  const spots = useMemo(() => new Map<string, Spot>(), []);
  const [over, setOver] = useState<(Spot & { anywhere: boolean }) | null>(null);
  const marked = useRef<Element | null>(null);

  useEffect(() => {
    let gone: ReturnType<typeof setTimeout> | undefined;
    const mark = (el: Element | null) => {
      if (marked.current === el) return;
      marked.current?.removeAttribute('data-drop-over');
      el?.setAttribute('data-drop-over', '');
      marked.current = el;
    };
    let waiting: { spot: Spot; timer: ReturnType<typeof setTimeout> } | undefined;
    const waitOver = (spot: Spot | undefined) => {
      if (waiting?.spot === spot) return;
      clearTimeout(waiting?.timer);
      waiting = spot?.onWait && { spot, timer: setTimeout(spot.onWait, WAIT_MS) };
    };
    const clear = () => {
      clearTimeout(gone);
      waitOver(undefined);
      mark(null);
      setOver(null);
    };
    const find = (e: DragEvent) => {
      const el = e.target instanceof Element ? e.target.closest('[data-drop]') : null;
      const spot = el ? spots.get(el.getAttribute('data-drop')!) : undefined;
      return { el: spot ? el : null, spot: spot ?? ANYWHERE, anywhere: !spot };
    };
    /** The place under dragged rows, if they may go there. The server has the last word; the sidebar's tree is enough here. */
    const placeForRows = (e: DragEvent) => {
      const drag = currentDrag();
      const { el, spot } = find(e);
      if (!drag || !spot.target || spot.target === 'own') return { el, spot, drag, target: null };
      const { target } = spot;
      const nodes = queryClient.getQueryData<TreeResponse>(['t', tenant.id, 'tree', target.spaceId])?.nodes ?? [];
      const above = target.parentId ? ancestorIds(nodes, target.parentId) : [];
      return { el, spot, drag, target: canGoInto(drag.items, drag.from, target, above) ? target : null };
    };
    const onDragOver = (e: DragEvent) => {
      if (currentDrag()) {
        const { el, spot, target } = placeForRows(e);
        waitOver(el ? spot : undefined);
        mark(target ? el : null);
        const label = target ? `Move to ${target.name}` : '';
        setOver((now) => (!target ? null : now?.label === label ? now : { label, target, anywhere: false }));
        if (target) e.preventDefault();
        if (target && e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        clearTimeout(gone);
        gone = setTimeout(clear, 600);
        return;
      }
      if (!hasFiles(e)) return;
      e.preventDefault();
      const { el, spot, anywhere } = find(e);
      waitOver(el ? spot : undefined);
      if (e.dataTransfer) e.dataTransfer.dropEffect = spot.target || anywhere ? 'copy' : 'none';
      mark(spot.target ? el : null);
      setOver((now) => (now?.label === spot.label && now.target === spot.target ? now : { ...spot, anywhere }));
      // No event says for sure that a drag has left the window; these stop coming.
      clearTimeout(gone);
      gone = setTimeout(clear, 600);
    };
    const onDrop = (e: DragEvent) => {
      if (currentDrag()) {
        const { drag, target } = placeForRows(e);
        if (!drag || !target) return;
        e.preventDefault();
        void move(drag.items, target);
        return;
      }
      if (!hasFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      const { spot, anywhere } = find(e);
      if (spot.target === 'own' || (!spot.target && !anywhere)) return;
      const { target } = spot;
      void readDrop(e.dataTransfer!).then((picked) => add(picked, target));
    };
    // Pasting files is dropping them on what has the focus, or on the screen when nothing has.
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || !e.clipboardData || e.clipboardData.files.length === 0) return;
      const active = document.activeElement;
      if (active?.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return;
      const el = active?.closest('[data-drop]') ?? document.querySelector('main [data-drop]');
      const target = el ? spots.get(el.getAttribute('data-drop')!)?.target : null;
      if (!target || target === 'own') return;
      e.preventDefault();
      void readDrop(e.clipboardData).then((picked) =>
        add({ ...picked, files: namePasted(picked.files.map((f) => f.file), new Date()).map((file, i) => ({ file, path: picked.files[i]!.path })) }, target)
      );
    };
    // The first hears every drop, also one a page's text keeps to itself.
    document.addEventListener('drop', clear, true);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    document.addEventListener('paste', onPaste);
    return () => {
      clear();
      document.removeEventListener('drop', clear, true);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      document.removeEventListener('paste', onPaste);
    };
  }, [add, move, spots, queryClient, tenant.id]);

  return (
    <SpotsContext.Provider value={spots}>
      {children}
      {over && (
        <div className="pointer-events-none fixed inset-x-0 bottom-8 z-[60] flex justify-center px-4" role="status">
          <span
            className={`max-w-full truncate rounded-full px-5 py-2.5 text-sm font-medium shadow-pop ${
              over.target || over.anywhere ? 'bg-accent text-accent-fg' : 'border border-line bg-surface text-muted'
            }`}
          >
            {over.label}
          </span>
        </div>
      )}
    </SpotsContext.Provider>
  );
}
