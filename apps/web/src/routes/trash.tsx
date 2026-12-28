import { useDeferredValue, useEffect, useRef, useState } from 'react';
import type { TrashItem } from '@kinote/contracts';
import { AppTopBar } from '../components/AppTopBar.js';
import { FileTypeTile } from '../components/FileTypeTile.js';
import { CloseIcon, FolderIcon, PageIcon, TrashIcon } from '../components/icons.js';
import { isKnownIcon } from '../lib/emoji.js';
import { Button, ErrorNote, Loading } from '../components/ui.js';
import { changedWhenInText } from '../lib/drive.js';
import { whenLabel } from '../lib/history.js';
import { useSpaceName, useTrash } from '../lib/queries.js';
import { useContentsActions } from '../lib/useContentsActions.js';
import { isElsewhere, useRows } from '../lib/useRows.js';

const where = (item: TrashItem, space: string) => (item.folder ? `${space} › ${item.folder}` : space);
const inside = (n: number) => (n === 0 ? '' : n === 1 ? 'and 1 item inside' : `and ${n} items inside`);

/** `/w/$tenantSlug/trash`: what was deleted in every space the person may put it back in, the newest first. */
export function TrashPage() {
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim());
  const { data, error, isPending } = useTrash(query);
  const actions = useContentsActions();
  const spaceName = useSpaceName();
  const list = useRef<HTMLDivElement>(null);
  const items = data?.items ?? [];
  const order = items.map((i) => i.id);
  const rows = useRows(order, list);
  const chosen = items.filter((i) => rows.selection.ids.has(i.id));

  // What is no longer listed is no longer chosen.
  const key = order.join();
  useEffect(() => {
    rows.setSelection((now) => {
      const ids = new Set([...now.ids].filter((id) => order.includes(id)));
      return ids.size === now.ids.size ? now : { ids, anchor: null };
    });
  }, [key]);

  const restore = (ids: string[]) => void actions.restore(ids);

  return (
    <div className="flex flex-col gap-3">
      <AppTopBar crumbs={<span className="truncate text-sm font-medium">Trash</span>} />
      <header className="flex flex-col gap-1 pt-3">
        <h1 className="text-[26px] font-semibold leading-[1.12] tracking-[-0.024em] md:text-[2.125rem]">Trash</h1>
        <p className="text-sm text-muted">Nothing here is erased. Restore puts things back where they were.</p>
      </header>
      <input
        type="search"
        aria-label="Search in Trash"
        placeholder="Search in Trash"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="h-9 w-full max-w-sm rounded-md border border-line bg-page px-3 text-sm max-md:h-11 max-md:max-w-none max-md:text-base"
      />
      <ErrorNote error={error} />
      {chosen.length > 0 && (
        <div role="toolbar" aria-label="Selected items" className="flex min-h-11 items-center gap-1 rounded-lg bg-accent-soft px-2">
          <button
            type="button"
            aria-label="Clear the selection"
            title="Clear the selection (Esc)"
            className="flex size-8 items-center justify-center rounded-md hover:bg-active max-md:size-11"
            onClick={() => rows.setSelection({ ids: new Set(), anchor: null })}
          >
            <CloseIcon />
          </button>
          <span role="status" className="mr-auto text-sm font-medium">
            {chosen.length} selected
          </span>
          <Button onClick={() => restore(chosen.map((i) => i.id))}>Restore</Button>
        </div>
      )}
      {isPending ? (
        <Loading what="Trash" />
      ) : items.length === 0 ? (
        !error && (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-muted">
            <span className="text-4xl">
              <TrashIcon />
            </span>
            <p className="text-sm">{query ? `Nothing in Trash is called “${query}”.` : 'Trash is empty.'}</p>
          </div>
        )
      ) : (
        <div
          ref={list}
          role="grid"
          aria-label="Trash"
          aria-multiselectable="true"
          onFocus={rows.onFocus}
          onKeyDown={(e) => {
            if (!isElsewhere(e.target as Element)) rows.key(e);
          }}
        >
          {items.map((item) => {
            const selected = rows.selection.ids.has(item.id);
            const what = inside(item.itemsInside);
            return (
              <div
                key={item.id}
                role="row"
                data-row={item.id}
                aria-selected={selected}
                aria-label={[item.title, what, `was in ${where(item, spaceName(item))}`].filter(Boolean).join(', ')}
                tabIndex={item.id === rows.reachable ? 0 : -1}
                onClick={(e) => rows.pick(e, item.id)}
                className={`group flex min-h-12 cursor-default select-none items-center gap-3 rounded-md border-b border-line/60 px-2 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                  selected ? 'bg-accent-soft' : 'hover:bg-hover'
                }`}
              >
                <div role="gridcell" className="flex min-w-0 flex-1 items-center gap-3">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={selected}
                    aria-label={`Select ${item.title}`}
                    tabIndex={-1}
                    onClick={(e) => {
                      e.stopPropagation();
                      rows.toggle(item.id);
                    }}
                    className="flex size-6 shrink-0 items-center justify-center max-md:size-11"
                  >
                    <span
                      aria-hidden="true"
                      className={`flex size-4 items-center justify-center rounded border text-[10px] leading-none ${selected ? 'border-accent bg-accent text-accent-fg' : 'border-faint bg-page'}`}
                    >
                      {selected ? '✓' : ''}
                    </span>
                  </button>
                  {item.kind === 'file' ? (
                    <FileTypeTile name={item.title} size={20} />
                  ) : (
                    <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center text-lg text-muted">
                      {isKnownIcon(item.icon) ? item.icon : item.itemsInside > 0 ? <FolderIcon /> : <PageIcon />}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">
                      {item.title} {what && <span className="font-normal text-muted">{what}</span>}
                    </span>
                    <span className="truncate text-xs text-muted">
                      {where(item, spaceName(item))} · deleted{' '}
                      <time dateTime={item.deletedAt} title={whenLabel(item.deletedAt)}>
                        {changedWhenInText(item.deletedAt)}
                      </time>
                      {item.deletedBy && ` by ${item.deletedBy}`}
                    </span>
                  </span>
                </div>
                <div role="gridcell" className="shrink-0">
                  <button
                    type="button"
                    aria-label={`Restore ${item.title}`}
                    tabIndex={item.id === rows.reachable ? 0 : -1}
                    className="rounded-md border border-line bg-surface px-2.5 py-1 text-sm font-medium hover:bg-active max-md:min-h-11"
                    onClick={(e) => {
                      e.stopPropagation();
                      restore([item.id]);
                    }}
                  >
                    Restore
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {data?.more && <p className="text-sm text-muted">Older things are not shown. Search for them by name.</p>}
    </div>
  );
}
