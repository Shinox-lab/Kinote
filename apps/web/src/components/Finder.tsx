import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { api } from '../lib/api.js';
import { documentHref } from '../lib/documentLink.js';
import { isKnownIcon } from '../lib/emoji.js';
import { finderRows, opensFinder, type FinderRow } from '../lib/finder.js';
import { useRecent, useSpaces, useTenantKey, useWorkspace } from '../lib/queries.js';
import { useFocusTrap } from '../lib/useFocusTrap.js';
import { FileTypeTile } from './FileTypeTile.js';
import { PageIcon, SearchIcon } from './icons.js';
import { ErrorNote } from './ui.js';

const RECENT_MOST = 8;

/** A text one may write in, with words of it selected: there the keys make a link. A drawing has its own use for them. */
function wordsSelected(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest('.excalidraw')) return true;
  const at = window.getSelection();
  const node = at?.anchorNode;
  if (!at || at.isCollapsed || !node) return false;
  return (node instanceof Element ? node : node.parentElement)?.closest('.bn-editor[contenteditable="true"]') != null;
}
/** A question, a menu or a preview is over the screen. */
const layerOpen = () => Array.from(document.querySelectorAll('[aria-modal="true"], [role="menu"]')).some((el) => !el.closest('[inert]'));

/** Ctrl/Cmd+K: go to a page, a file or a space by its name, from anywhere. */
export function Finder() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!opensFinder(e, wordsSelected(e.target), layerOpen())) return;
      e.preventDefault();
      setOpen(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);
  return open ? <FinderWindow onClose={() => setOpen(false)} /> : null;
}

function RowIcon({ row }: { row: FinderRow }) {
  if (row.kind === 'file') return <FileTypeTile name={row.title} size={20} />;
  if (row.kind === 'search') return <SearchIcon />;
  if (row.kind === 'space') return <span className="flex size-5 items-center justify-center rounded bg-accent-soft text-[11px] font-semibold text-accent-text">{row.title.trim().slice(0, 1).toUpperCase()}</span>;
  if (isKnownIcon(row.icon)) return <span aria-hidden="true">{row.icon}</span>;
  return <PageIcon />;
}

function FinderWindow({ onClose }: { onClose: () => void }) {
  const { tenant } = useWorkspace();
  const navigate = useNavigate();
  const { data: spaces = [] } = useSpaces();
  const { data: recent = [], isPending: starting } = useRecent(RECENT_MOST);
  const [q, setQ] = useState('');
  const words = q.trim();
  const { data, error, isPlaceholderData } = useQuery({
    queryKey: useTenantKey('find', 'any', words),
    queryFn: () => api.find({ q: words, type: 'any' }),
    enabled: words !== '',
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const rows = finderRows({ q, recent, found: data, late: isPlaceholderData, spaces });
  // The one chosen with the arrows stays chosen while answers come in; otherwise it is the first.
  const [picked, setPicked] = useState<string | null>(null);
  const at = Math.max(0, rows.findIndex((r) => r.key === picked));
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useFocusTrap(panel, true, onClose);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [at, rows.length]);

  const hrefOf = (row: FinderRow) => {
    const base = `/w/${encodeURIComponent(tenant.slug)}`;
    if (row.kind === 'search') return `${base}/search?q=${encodeURIComponent(words)}`;
    if (row.kind === 'space') return `${base}/s/${encodeURIComponent(spaces.find((s) => s.id === row.id)!.slug)}`;
    return documentHref(tenant.slug, row.kind, row.id!);
  };
  const go = (row: FinderRow, newTab: boolean) => {
    if (newTab) return void window.open(hrefOf(row), '_blank', 'noopener');
    onClose();
    void navigate({ href: hrefOf(row) });
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-center bg-overlay px-4 pt-[12vh] max-md:p-0"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Go to a page, a file or a space"
        className="flex h-fit max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-pop max-md:h-full max-md:max-h-none max-md:max-w-none max-md:rounded-none"
      >
        <input
          type="text"
          role="combobox"
          aria-label="Go to"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={rows[at] ? `${id}-${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Go to a page, a file or a space"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPicked(null);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
            if (step && rows.length > 0) {
              e.preventDefault();
              setPicked(rows[(at + step + rows.length) % rows.length]!.key);
            } else if (e.key === 'Enter' && rows[at]) {
              e.preventDefault();
              go(rows[at], e.ctrlKey || e.metaKey);
            }
          }}
          className="h-14 shrink-0 border-b border-line bg-transparent px-4 text-base text-fg outline-none placeholder:text-muted"
        />
        <ErrorNote error={error} />
        <ul ref={list} id={`${id}-list`} role="listbox" aria-label={words ? 'Found' : 'Recent'} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {rows.map((row, i) => (
            <li key={row.key} role="presentation">
              <a
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === at}
                tabIndex={-1}
                href={hrefOf(row)}
                onPointerMove={() => i !== at && setPicked(row.key)}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                  e.preventDefault();
                  go(row, false);
                }}
                className={`flex items-center gap-3 rounded-md px-2.5 py-2 text-sm text-fg max-md:min-h-12 ${i === at ? 'bg-hover' : ''}`}
              >
                <span className="flex size-5 shrink-0 items-center justify-center text-muted">
                  <RowIcon row={row} />
                </span>
                <span className="min-w-0 truncate">{row.title}</span>
                {row.within && <span className="ml-auto min-w-0 max-w-[45%] shrink-0 truncate text-xs text-muted">{row.within}</span>}
              </a>
            </li>
          ))}
          {rows.length === 0 && !starting && <li className="px-2.5 py-3 text-sm text-muted">Type a name.</li>}
        </ul>
        <p aria-hidden="true" className="border-t border-line px-4 py-2 text-xs text-muted max-md:hidden">
          ↑↓ to choose · Enter to open · Ctrl+Enter in a new tab · Esc to close
        </p>
      </div>
    </div>,
    document.body
  );
}
