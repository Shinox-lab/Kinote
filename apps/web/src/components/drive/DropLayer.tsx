import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { namePasted, readDrop } from '../../lib/pickFolder.js';
import { useUploads, type UploadTarget } from '../../lib/useUploads.js';

interface Spot {
  label: string;
  /** Where files go; `own` for a place that takes them itself (a page's text), null for one that takes none. */
  target: UploadTarget | 'own' | null;
}
const SpotsContext = createContext<Map<string, Spot> | null>(null);
const ANYWHERE: Spot = { label: 'Choose where to put it', target: null };

/** Marks an element as a place for files: spread the result on it. The innermost one under the pointer counts. */
export function useDropSpot(target: UploadTarget | 'own' | null, label: string): { 'data-drop': string } {
  const id = useId();
  const spots = useContext(SpotsContext);
  useEffect(() => {
    spots?.set(id, { target, label });
  });
  useEffect(() => () => void spots?.delete(id), [spots, id]);
  return { 'data-drop': id };
}

/** Whether a drag carries files, not text or one of our own rows. */
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

/**
 * Takes files dropped anywhere in the console, and says where they will land while they are held over it. Nowhere does a
 * dropped file make the browser leave the page.
 */
export function DropLayer({ children }: { children: ReactNode }) {
  const { add } = useUploads();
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
    const clear = () => {
      clearTimeout(gone);
      mark(null);
      setOver(null);
    };
    const find = (e: DragEvent) => {
      const el = e.target instanceof Element ? e.target.closest('[data-drop]') : null;
      const spot = el ? spots.get(el.getAttribute('data-drop')!) : undefined;
      return { el: spot ? el : null, spot: spot ?? ANYWHERE, anywhere: !spot };
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const { el, spot, anywhere } = find(e);
      if (e.dataTransfer) e.dataTransfer.dropEffect = spot.target || anywhere ? 'copy' : 'none';
      mark(spot.target ? el : null);
      setOver((now) => (now?.label === spot.label && now.target === spot.target ? now : { ...spot, anywhere }));
      // No event says for sure that a drag has left the window; these stop coming.
      clearTimeout(gone);
      gone = setTimeout(clear, 600);
    };
    const onDrop = (e: DragEvent) => {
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
  }, [add, spots]);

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
