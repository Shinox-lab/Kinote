import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMediaQuery } from '../../lib/useMediaQuery.js';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** Its key, shown beside it. */
  hint?: string;
  danger?: boolean;
  /** One of several of which one is on. */
  checked?: boolean;
  /** A line above it. */
  apart?: boolean;
  /** What it and those after it are about, said above it. */
  group?: string;
  icon?: ReactNode;
}
export interface MenuPlace {
  x: number;
  y: number;
  /** The menu's right edge is at `x`, not its left. */
  right?: boolean;
  /** The menu ends at `y`, not begins there. */
  up?: boolean;
}

/** The place just under a button, or where a right click was. */
export function menuUnder(el: Element, right = false): MenuPlace {
  const box = el.getBoundingClientRect();
  return { x: right ? box.right : box.left, y: box.bottom + 4, right };
}

/** The place just above a button at the bottom of the screen. */
export function menuOver(el: Element): MenuPlace {
  const box = el.getBoundingClientRect();
  return { x: box.left, y: box.top - 4, up: true };
}

/**
 * The one kind of menu: a list where the pointer was or under a button, and a sheet from the bottom on a phone. Arrow
 * keys and first letters walk it; Escape, Tab and a click elsewhere close it.
 */
export function Menu({ label, items, at, onClose }: { label: string; items: readonly MenuItem[]; at: MenuPlace; onClose: () => void }) {
  const phone = useMediaQuery('(max-width: 767px)');
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (phone || !panel.current) return;
    const { offsetWidth: w, offsetHeight: h } = panel.current;
    const left = Math.max(8, Math.min(at.right ? at.x - w : at.x, window.innerWidth - w - 8));
    setPlace({ left, top: Math.max(8, Math.min(at.up ? at.y - h : at.y, window.innerHeight - h - 8)) });
  }, [phone, at.x, at.y, at.right, at.up]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const buttons = () => Array.from(panel.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    (buttons().find((b) => b.getAttribute('aria-checked') === 'true') ?? buttons()[0])?.focus({ preventScroll: true });
    const onKeyDown = (e: KeyboardEvent) => {
      const list = buttons();
      const now = list.indexOf(document.activeElement as HTMLElement);
      const go = (i: number) => {
        e.preventDefault();
        list[(i + list.length) % list.length]?.focus();
      };
      // Nothing under the menu hears the keys meant for it.
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        close.current();
      } else if (e.key === 'ArrowDown') go(now + 1);
      else if (e.key === 'ArrowUp') go(now < 0 ? -1 : now - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(-1);
      else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey) {
        const order = [...list.slice(now + 1), ...list.slice(0, now + 1)];
        order.find((b) => b.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) close.current();
    };
    // A menu placed by where something was would point at nothing after these.
    const onMove = () => close.current();
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onMove);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onMove);
      // Whatever was chosen may have put the focus somewhere itself.
      if (opener?.isConnected && (document.activeElement === document.body || document.activeElement === null)) opener.focus({ preventScroll: true });
    };
  }, []);

  const choose = (item: MenuItem) => {
    onClose();
    // After the menu has gone and the focus is back, so what opens next keeps the focus it takes.
    setTimeout(item.onSelect, 0);
  };
  const button = (item: MenuItem) => (
    <button
      type="button"
      role={item.checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={item.checked}
      tabIndex={-1}
      onClick={() => choose(item)}
      className={`flex w-full items-center gap-3 rounded px-2.5 py-1.5 text-left text-sm outline-none max-md:min-h-12 max-md:px-4 max-md:text-base ${item.apart && !item.group ? 'mt-1 border-t border-line pt-2' : ''} ${
        item.danger ? 'text-danger hover:bg-danger-bg focus:bg-danger-bg' : 'text-fg hover:bg-hover focus:bg-hover'
      }`}
    >
      {item.icon && (
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-muted">
          {item.icon}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.checked && <span aria-hidden="true">✓</span>}
      {item.hint && (
        <span aria-hidden="true" className="text-xs text-muted max-md:hidden">
          {item.hint}
        </span>
      )}
    </button>
  );
  const list = items.map((item, i) => (
    <Fragment key={i}>
      {item.group && (
        <p role="presentation" className={`px-2.5 pb-1 pt-1.5 text-xs text-muted max-md:px-4 ${item.apart ? 'mt-1 border-t border-line pt-2.5' : ''}`}>
          {item.group}
        </p>
      )}
      {button(item)}
    </Fragment>
  ));

  if (phone) {
    return createPortal(
      <div className="fixed inset-0 z-[60] flex items-end bg-overlay">
        <div ref={panel} role="menu" aria-label={label} className="sheet max-h-[80vh] w-full overflow-y-auto rounded-t-2xl border-t border-line bg-surface p-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-pop">
          <p aria-hidden="true" className="truncate px-4 py-2 text-sm font-medium text-muted">
            {label}
          </p>
          {list}
        </div>
      </div>,
      document.body
    );
  }
  return createPortal(
    <div
      ref={panel}
      role="menu"
      aria-label={label}
      style={place ?? { left: 0, top: 0, opacity: 0 }}
      className="fixed z-[60] max-h-[calc(100vh-1rem)] min-w-48 max-w-72 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-pop"
    >
      {list}
    </div>,
    document.body
  );
}

/** A button with a {@link Menu} under it. */
export function MenuButton({
  label,
  title,
  items,
  className,
  right,
  up,
  tabIndex,
  children,
}: {
  /** What the button is called, and the menu it opens. */
  label: string;
  title?: string;
  items: readonly MenuItem[];
  className: string;
  right?: boolean;
  up?: boolean;
  tabIndex?: number;
  children: ReactNode;
}) {
  const [at, setAt] = useState<MenuPlace | null>(null);
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        tabIndex={tabIndex}
        className={className}
        onClick={(e) => setAt(up ? menuOver(e.currentTarget) : menuUnder(e.currentTarget, right))}
      >
        {children}
      </button>
      {at && <Menu label={label} items={items} at={at} onClose={() => setAt(null)} />}
    </>
  );
}
