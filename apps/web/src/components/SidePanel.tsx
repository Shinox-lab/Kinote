import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useFocusTrap } from '../lib/useFocusTrap.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import { CloseIcon } from './icons.js';

/** From this width the screen makes room for the panel; below, it lies over the screen, and on a phone it fills it. */
const ROOM = '(min-width: 1200px)';

/** The frame of the one panel on the right. Escape closes it, and the focus goes back to what opened it. */
export function SidePanel({ title, icon, label, onClose, children }: { title: string; icon?: ReactNode; label: string; onClose: () => void; children: ReactNode }) {
  const beside = useMediaQuery(ROOM);
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // Over the screen it is a layer like any other. Beside it, one may go on working in the page.
  useFocusTrap(panel, !beside, () => close.current());
  useEffect(() => {
    if (!beside) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent) => {
      // A button that went away while it had the focus leaves it on the body.
      const mine = document.activeElement === document.body || panel.current?.contains(document.activeElement);
      if (e.key !== 'Escape' || !mine) return;
      e.preventDefault();
      // What is behind it stays open.
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      // Someone who went back to the page keeps their place in it.
      if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true });
    };
  }, [beside]);
  useLayoutEffect(() => {
    if (!beside) return;
    document.documentElement.dataset.sidePanel = '';
    return () => void delete document.documentElement.dataset.sidePanel;
  }, [beside]);
  useEffect(() => {
    if (beside) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [beside]);

  return (
    <>
      {!beside && <div aria-hidden="true" className="fixed inset-0 z-[54] bg-overlay" onClick={onClose} />}
      <aside
        ref={panel}
        tabIndex={-1}
        aria-label={label}
        {...(beside ? {} : { role: 'dialog', 'aria-modal': true })}
        className="fixed inset-y-0 right-0 z-[55] flex w-[360px] max-w-full flex-col border-l border-line bg-surface text-sm outline-none max-[1199px]:shadow-pop max-md:w-full"
      >
        <div className="flex items-start gap-2 px-4 pt-3 max-md:items-center">
          {icon && <span className="pt-1 max-md:pt-0">{icon}</span>}
          <h2 className="min-w-0 flex-1 break-words py-0.5 text-base font-semibold">{title}</h2>
          <button type="button" aria-label="Close panel" title="Close (Esc)" className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg max-md:size-11" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        {children}
      </aside>
    </>
  );
}
