import { memo, useRef, type DragEvent, type MouseEvent } from 'react';
import { Link } from '@tanstack/react-router';
import type { ContentsItem } from '@kinote/contracts';
import { changedWhen, stateWord } from '../../lib/drive.js';
import { formatBytes } from '../../lib/fileUi.js';
import { previewLink } from '../../lib/usePreview.js';
import { DocumentLink } from '../DocumentLink.js';
import { MoreIcon } from '../icons.js';
import { TitleInput } from '../sidebar/TitleInput.js';
import { useDropSpot } from './DropLayer.js';
import { Thumbnail } from '../Thumbnail.js';
import { ItemIcon } from './ItemIcon.js';

/** What a row tells the list. These stay the same between renders, so a row is drawn again only when it changes. */
export interface RowEvents {
  click: (e: MouseEvent, id: string) => void;
  /** A tap, before a link in the row hears it; true when it was for choosing the row. */
  tap: (id: string) => boolean;
  toggle: (id: string) => void;
  menu: (id: string, at: { x: number; y: number; right?: boolean }) => void;
  drag: (e: DragEvent, id: string) => void;
  /** A finger held on it. */
  hold: (id: string) => void;
  rename: (id: string, title: string | null) => void;
}

const HOLD_MS = 450;

/** The box that shows and changes whether a row is chosen. The row itself does it by keyboard, with Space. */
function Tick({ item, selected, onToggle, className }: { item: ContentsItem; selected: boolean; onToggle: (id: string) => void; className: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={`Select ${item.title}`}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(item.id);
        e.currentTarget.closest<HTMLElement>('[role="row"]')?.focus({ preventScroll: true });
      }}
      className={`flex shrink-0 items-center justify-center rounded ${className}`}
    >
      <span
        aria-hidden="true"
        className={`flex size-4 items-center justify-center rounded border text-[10px] leading-none ${selected ? 'border-accent bg-accent text-accent-fg' : 'border-faint bg-page'}`}
      >
        {selected ? '✓' : ''}
      </span>
    </button>
  );
}

export const ContentsRow = memo(function ContentsRow({
  item,
  spaceId,
  tenantSlug,
  layout,
  selected,
  current,
  renaming,
  canEdit,
  touch,
  on,
}: {
  item: ContentsItem;
  spaceId: string;
  tenantSlug: string;
  layout: 'list' | 'grid';
  selected: boolean;
  /** The one row Tab reaches. */
  current: boolean;
  renaming: boolean;
  canEdit: boolean;
  /** Fingers, not a mouse: rows are not dragged. */
  touch: boolean;
  on: RowEvents;
}) {
  const label = canEdit ? `Add to ${item.title}` : `You can't add files to ${item.title}`;
  const spot = useDropSpot(canEdit ? { spaceId, parentId: item.id, name: item.title } : null, label);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const held = useRef(false);
  const letGo = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  const word = stateWord(item.state);
  const when = changedWhen(item.changedAt);
  const exact = new Date(item.changedAt).toLocaleString();
  const grid = layout === 'grid';

  const linkClass = `min-w-0 rounded text-fg hover:underline ${grid ? 'line-clamp-2 break-words text-sm font-medium' : 'truncate text-sm font-medium'}`;
  // A page opens as a page, a file over the list it is in.
  const name = renaming ? (
    <TitleInput title={item.title} file={item.kind === 'file'} onSave={(title) => on.rename(item.id, title)} onCancel={() => on.rename(item.id, null)} />
  ) : item.kind === 'file' ? (
    <Link {...previewLink(item.id)} tabIndex={-1} draggable={false} className={linkClass}>
      {item.title}
    </Link>
  ) : (
    <DocumentLink
      tenantSlug={tenantSlug}
      kind={item.kind}
      id={item.id}
      tabIndex={-1}
      draggable={false}
      className={linkClass}
    >
      {item.title}
    </DocumentLink>
  );
  const notes = (
    <>
      {item.inText && <span className="shrink-0 rounded bg-hover px-1.5 text-xs text-muted">In text</span>}
      {word && <span className={`shrink-0 rounded px-1.5 text-xs ${item.state === 'failed' ? 'bg-danger-bg text-danger' : 'bg-hover text-muted'}`}>{word}</span>}
    </>
  );
  const more = (
    <button
      type="button"
      aria-label={`Actions for ${item.title}`}
      aria-haspopup="menu"
      tabIndex={current ? 0 : -1}
      onClick={(e) => {
        e.stopPropagation();
        const box = e.currentTarget.getBoundingClientRect();
        on.menu(item.id, { x: box.right, y: box.bottom + 4, right: true });
      }}
      className={`flex size-8 shrink-0 items-center justify-center rounded-md text-lg text-muted hover:bg-active focus-visible:opacity-100 max-md:size-11 ${
        touch ? '' : 'opacity-0 group-hover:opacity-100 group-focus:opacity-100 group-aria-selected:opacity-100'
      }`}
    >
      <MoreIcon />
    </button>
  );
  const tick = (
    <Tick
      item={item}
      selected={selected}
      onToggle={on.toggle}
      className={
        grid
          ? `absolute left-2 top-2 size-6 ${selected ? '' : 'opacity-0 group-hover:opacity-100 group-focus:opacity-100 in-data-[selecting]:opacity-100'}`
          : 'size-8 max-md:hidden max-md:in-data-[selecting]:flex max-md:in-data-[selecting]:size-11'
      }
    />
  );

  return (
    <div
      role="row"
      aria-selected={selected}
      aria-label={[item.title, item.inText ? 'in text' : '', word ?? '', `changed ${when}`].filter(Boolean).join(', ')}
      tabIndex={current ? 0 : -1}
      data-row={item.id}
      {...(item.kind === 'page' ? spot : {})}
      draggable={canEdit && !item.fixed && !touch && !renaming}
      onDragStart={(e) => on.drag(e, item.id)}
      onClickCapture={(e) => {
        const after = held.current;
        held.current = false;
        const onButton = (e.target as Element).closest('button') !== null;
        if (!after && (!touch || onButton || !on.tap(item.id))) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => on.click(e, item.id)}
      onContextMenu={(e) => {
        if (renaming) return;
        e.preventDefault();
        e.stopPropagation();
        // A finger held down asks for this too, and has chosen the row by then.
        if (hold.current || held.current) return;
        const box = e.currentTarget.getBoundingClientRect();
        on.menu(item.id, { x: e.clientX || box.left + 40, y: e.clientY || box.bottom });
      }}
      onPointerDown={(e) => {
        held.current = false;
        if (e.pointerType !== 'touch') return;
        letGo();
        const timer = setTimeout(() => {
          hold.current = null;
          held.current = true;
          on.hold(item.id);
        }, HOLD_MS);
        hold.current = { timer, x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 10) letGo();
      }}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      className={`group cursor-default select-none outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
        grid
          ? `contents-card relative flex flex-col rounded-xl border p-3 ${selected ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:border-faint'}`
          : `contents-row flex min-h-11 items-center gap-2 rounded-md border-b border-line/60 px-1 max-md:min-h-14 ${selected ? 'bg-accent-soft' : 'hover:bg-hover'}`
      }`}
    >
      {grid ? (
        <div role="gridcell" className="flex min-h-0 flex-1 flex-col gap-2">
          {tick}
          <div className="flex h-28 items-center justify-center">
            {item.versionId && item.thumbnail === 'ready' ? (
              <Thumbnail versionId={item.versionId} instead={<ItemIcon item={item} large />} className="max-h-full max-w-full rounded border border-line object-contain" />
            ) : (
              <ItemIcon item={item} large />
            )}
          </div>
          <div className="flex min-w-0 items-start gap-1">
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
              {name}
              <span className="flex flex-wrap items-center gap-1 text-xs text-muted">
                <time dateTime={item.changedAt} title={exact}>
                  {when}
                </time>
                {notes}
              </span>
            </div>
            {more}
          </div>
        </div>
      ) : (
        <>
          <div role="gridcell" className="flex min-w-0 flex-1 items-center gap-2 md:pr-3">
            {tick}
            <ItemIcon item={item} />
            <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-center md:gap-2">
              {name}
              <span className="flex items-center gap-1.5">
                <span className="text-xs text-muted md:hidden">{when}</span>
                {notes}
              </span>
            </span>
          </div>
          <div role="gridcell" className="w-24 shrink-0 text-xs text-muted max-md:hidden">
            <time dateTime={item.changedAt} title={exact}>
              {when}
            </time>
          </div>
          <div role="gridcell" className="hidden w-32 shrink-0 truncate text-xs text-muted @3xl:block">
            {item.changedBy}
          </div>
          <div role="gridcell" className="w-20 shrink-0 text-right text-xs tabular-nums text-muted max-md:hidden">
            {item.sizeBytes !== null ? formatBytes(item.sizeBytes) : item.itemsInside > 0 ? `${item.itemsInside} ${item.itemsInside === 1 ? 'item' : 'items'}` : ''}
          </div>
          <div role="gridcell" className="shrink-0">
            {more}
          </div>
        </>
      )}
    </div>
  );
});
