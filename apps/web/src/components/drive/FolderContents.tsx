import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { ContentsItem, SpaceResponse } from '@kinote/contracts';
import { api, errorMessage } from '../../lib/api.js';
import {
  afterRemoval,
  contentsShown,
  itemActions,
  listed,
  loadView,
  NOTHING,
  saveView,
  sortContents,
  toggleSelected,
  type ItemAction,
  type SortBy,
  type View,
} from '../../lib/drive.js';
import { startDrag } from '../../lib/dragItems.js';
import { useContents, useRefresh, useWorkspace } from '../../lib/queries.js';
import { useContentsActions } from '../../lib/useContentsActions.js';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { isElsewhere, useRows } from '../../lib/useRows.js';
import { usePreview } from '../../lib/usePreview.js';
import { useUploads } from '../../lib/useUploads.js';
import { FolderIcon } from '../icons.js';
import { TitleInput } from '../sidebar/TitleInput.js';
import { ErrorNote } from '../ui.js';
import { Menu, MenuButton, type MenuItem, type MenuPlace } from '../ui/Menu.js';
import { useToast } from '../ui/toast.js';
import { ContentsRow, type RowEvents } from './ContentsRow.js';
import { DetailsPanel } from './DetailsPanel.js';
import { SelectionBar } from './SelectionBar.js';

const SORTS: { by: SortBy; label: string }[] = [
  { by: 'name', label: 'Name' },
  { by: 'changed', label: 'Changed' },
  { by: 'size', label: 'Size' },
];
const ACTION: Record<ItemAction, { label: string; hint?: string }> = {
  open: { label: 'Open', hint: 'Enter' },
  rename: { label: 'Rename', hint: 'F2' },
  move: { label: 'Move to…' },
  download: { label: 'Download' },
  copyLink: { label: 'Copy link' },
  newVersion: { label: 'Upload new version' },
  details: { label: 'Details' },
  delete: { label: 'Delete', hint: 'Del' },
};

/**
 * What is in a folder: a space's top level, or what a page holds. Rows open, are selected, moved, renamed and deleted
 * here, by mouse, keyboard or finger. Nothing is drawn for a page with text and nothing in it.
 */
export function FolderContents({
  space,
  parentId,
  folder,
  hasText,
  isCollection = false,
  canEdit,
  newItems,
  naming,
  onNaming,
}: {
  space: Pick<SpaceResponse, 'id' | 'name' | 'slug' | 'myRole'>;
  /** The page whose contents these are; null for the top of the space. */
  parentId: string | null;
  /** That page's name; null at the top. */
  folder: string | null;
  hasText: boolean;
  isCollection?: boolean;
  canEdit: boolean;
  /** What + New has, for a right click on empty space. */
  newItems: MenuItem[];
  /** A new folder is being named, from + New. */
  naming: boolean;
  onNaming: (on: boolean) => void;
}) {
  const { tenant } = useWorkspace();
  const { data, error, isPending } = useContents(space.id, parentId, { poll: true });
  const actions = useContentsActions();
  const { replace } = useUploads();
  const toast = useToast();
  const refresh = useRefresh();
  const navigate = useNavigate();
  const touch = useMediaQuery('(pointer: coarse)');
  const [view, setView] = useState<View>(() => loadView());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ at: MenuPlace; ids: string[] | null } | null>(null);
  const root = useRef<HTMLElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const versionOf = useRef<ContentsItem | null>(null);
  /** The row to put the focus on once it is drawn, after a rename, a delete or a new folder. */
  const focusNext = useRef<string | null>(null);

  const here = { spaceId: space.id, parentId, folder };
  const target = { spaceId: space.id, parentId, name: folder ?? space.name };
  const items = useMemo(() => sortContents(listed({ isCollection }, data?.items ?? []), view.by, view.dir), [data, isCollection, view.by, view.dir]);
  const order = useMemo(() => items.map((i) => i.id), [items]);
  const rows = useRows(order, grid, () => (view.layout === 'grid' ? across(grid.current) : 1));
  const { selection, setSelection, rowOf, focusRow } = rows;
  // What someone else moved away or deleted is no longer chosen.
  const chosen = useMemo(() => items.filter((i) => selection.ids.has(i.id)), [items, selection]);

  useLayoutEffect(() => {
    const id = focusNext.current;
    if (id === null) return;
    // Only when the focus was lost with the row that had it, not when the person has gone on to something else.
    const active = document.activeElement;
    if (active && active !== document.body && !grid.current?.contains(active) && !root.current?.contains(active)) return;
    if (rowOf(id)) {
      focusNext.current = null;
      focusRow(id);
    } else if (order.length === 0) root.current?.focus({ preventScroll: true });
  });

  const change = (next: Partial<View>) => {
    const changed = { ...view, ...next };
    setView(changed);
    saveView(changed);
  };

  const create = useMutation({
    mutationFn: (name: string) => api.createFolder({ space_id: space.id, parent_id: parentId, name }),
    onSuccess: (made) => {
      focusNext.current = made.id;
      void refresh('contents', space.id);
      void refresh('tree', space.id);
    },
    onError: (err) => toast.show({ text: errorMessage(err), bad: true }),
  });

  const act = (action: ItemAction, on: readonly ContentsItem[]) => {
    const [one] = on;
    if (!one) return;
    const gone = () => setSelection(NOTHING);
    const next = afterRemoval(order, new Set(on.map((i) => i.id)));
    switch (action) {
      case 'open':
        rowOf(one.id)?.querySelector('a')?.click();
        break;
      case 'rename':
        setRenaming(one.id);
        break;
      case 'move':
        actions.askMove(on, here, () => {
          focusNext.current = next;
          gone();
        });
        break;
      case 'delete':
        focusNext.current = next;
        actions.remove(on, gone);
        break;
      case 'download':
        void actions.download(on);
        break;
      case 'copyLink':
        void actions.copyLink(one);
        break;
      case 'newVersion':
        versionOf.current = one;
        versionInput.current?.click();
        break;
      case 'details':
        setDetails(one.id);
        break;
    }
  };

  const search = () => void navigate({ to: '/w/$tenantSlug/search', params: { tenantSlug: tenant.slug }, search: { space: space.id } });
  const onKeyDown = (e: KeyboardEvent) => {
    if (isElsewhere(e.target as Element)) return;
    const mod = e.ctrlKey || e.metaKey;
    const id = (e.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row ?? null;
    const onRow = id !== null && (e.target as Element).getAttribute('role') === 'row';
    const does = (work: () => void) => {
      e.preventDefault();
      work();
    };
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') return does(() => void actions.undo());
    if (e.key === '/' && !mod && !e.altKey) return does(search);
    if (rows.key(e)) return;
    if (!id || mod || e.altKey) return;
    const item = items.find((i) => i.id === id);
    if (!item) return;
    const on = selection.ids.has(id) ? chosen : [item];
    const may = itemActions(on, space.myRole);
    if (e.key === 'Enter' && onRow) return does(() => act('open', [item]));
    if (e.key === 'F2') return does(() => void (canEdit && !item.fixed && setRenaming(id)));
    if (e.key === 'Delete') return does(() => void (canEdit && may.includes('delete') && act('delete', on)));
  };

  // The rows keep the same functions, which look at what is so now.
  const now = useRef<RowEvents>(null!);
  now.current = {
    click: (e, id) => {
      const link = (e.target as Element).closest('a');
      rows.setCurrent(id);
      if (touch) {
        if (!link && !isElsewhere(e.target as Element)) act('open', items.filter((i) => i.id === id));
        return;
      }
      if (isElsewhere(e.target as Element)) return;
      if (link && !e.shiftKey) return;
      if (link) e.preventDefault();
      // As in any list of files, twice opens: the first click has chosen it.
      if (e.detail === 2 && !e.shiftKey && !e.ctrlKey && !e.metaKey) return act('open', items.filter((i) => i.id === id));
      rows.pick(e, id);
    },
    tap: (id) => {
      if (selection.ids.size === 0) return false;
      setSelection(toggleSelected(selection, id));
      return true;
    },
    toggle: rows.toggle,
    hold: (id) => setSelection(toggleSelected(selection, id)),
    menu: (id, at) => {
      rows.setCurrent(id);
      const several = selection.ids.has(id) && chosen.length > 1;
      if (!several && selection.ids.size > 0) setSelection({ ids: new Set([id]), anchor: id });
      setMenu({ at, ids: several ? chosen.map((i) => i.id) : [id] });
    },
    drag: (e, id) => {
      const dragged = selection.ids.has(id) ? chosen : items.filter((i) => i.id === id);
      startDrag(e, { items: dragged.filter((i) => !i.fixed).map(({ id, title }) => ({ id, title })), from: here });
    },
    rename: (id, title) => {
      setRenaming(null);
      focusNext.current = id;
      const item = items.find((i) => i.id === id);
      if (item && title !== null && title !== item.title) void actions.rename(item, title);
    },
  };
  const events = useMemo<RowEvents>(
    () => ({
      click: (...a) => now.current.click(...a),
      tap: (...a) => now.current.tap(...a),
      toggle: (...a) => now.current.toggle(...a),
      menu: (...a) => now.current.menu(...a),
      drag: (...a) => now.current.drag(...a),
      hold: (...a) => now.current.hold(...a),
      rename: (...a) => now.current.rename(...a),
    }),
    []
  );
  // Closing a preview leaves the focus on the file that was shown last, which may not be the one it opened on.
  const { previewId } = usePreview();
  const seen = useRef(previewId);
  useEffect(() => {
    const last = seen.current;
    seen.current = previewId;
    if (last && !previewId && order.includes(last)) {
      const timer = setTimeout(() => focusRow(last), 0);
      return () => clearTimeout(timer);
    }
  }, [previewId]);
  // Another folder starts with nothing chosen.
  useEffect(() => {
    setSelection(NOTHING);
    rows.setCurrent(null);
    setRenaming(null);
    focusNext.current = null;
  }, [space.id, parentId]);

  const menuItems = (ids: readonly string[]): MenuItem[] => {
    const on = items.filter((i) => ids.includes(i.id));
    return itemActions(on, canEdit ? space.myRole : 'viewer')
      .map((a) => ({ ...ACTION[a], onSelect: () => act(a, on), ...(a === 'delete' ? { danger: true, apart: true } : {}) }));
  };

  // Until the list has come there is nothing to say; a page with text may well have nothing in it.
  if (!naming && (data ? !contentsShown({ hasText, isCollection }, data.items) : hasText || isCollection)) return null;

  const heading =
    chosen.length > 0 ? (
      <SelectionBar count={chosen.length} actions={itemActions(chosen, canEdit ? space.myRole : 'viewer')} onAction={(a) => act(a, chosen)} onClear={() => setSelection(NOTHING)} />
    ) : (
      <div className="flex min-h-11 items-center gap-2">
        <h2 className="mr-auto text-sm font-medium text-muted">
          Contents{data && <span className="font-normal"> · {items.length === 1 ? '1 item' : `${items.length} items`}</span>}
        </h2>
        <MenuButton
          label={`Sort: ${SORTS.find((s) => s.by === view.by)!.label}`}
          title="Sort"
          right
          className="rounded-md px-2 py-1 text-sm text-muted hover:bg-hover hover:text-fg max-md:min-h-11"
          items={SORTS.map((s) => ({
            label: s.label,
            checked: s.by === view.by,
            // The same again turns it round.
            onSelect: () => change(s.by === view.by ? { dir: view.dir === 'asc' ? 'desc' : 'asc' } : { by: s.by, dir: s.by === 'name' ? 'asc' : 'desc' }),
          }))}
        >
          <span className="max-sm:hidden">Sort: </span>
          {SORTS.find((s) => s.by === view.by)!.label} <span aria-hidden="true">{view.dir === 'asc' ? '↑' : '↓'}</span>
        </MenuButton>
        <div role="group" aria-label="Show as" className="flex rounded-md border border-line p-0.5 text-sm">
          {(['list', 'grid'] as const).map((layout) => (
            <button
              key={layout}
              type="button"
              aria-pressed={view.layout === layout}
              onClick={() => change({ layout })}
              className={`rounded px-2 py-0.5 max-md:min-h-9 ${view.layout === layout ? 'bg-active font-medium text-fg' : 'text-muted hover:text-fg'}`}
            >
              {layout === 'list' ? 'List' : 'Grid'}
            </button>
          ))}
        </div>
      </div>
    );

  const shownDetails = items.find((i) => i.id === details);

  let body: ReactNode;
  if (error && !data) body = <ErrorNote error={error} />;
  else if (isPending) {
    body = (
      <div role="status" aria-label="Loading the contents" className="flex flex-col">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex h-11 items-center gap-3 border-b border-line/60 px-3">
            <span className="size-5 rounded bg-hover" />
            <span className="h-3 rounded bg-hover" style={{ width: `${34 - i * 3}%` }} />
          </div>
        ))}
      </div>
    );
  } else if (items.length === 0 && !naming) {
    body = (
      <p className="rounded-xl border border-dashed border-line px-4 py-10 text-center text-sm text-muted">
        {canEdit ? 'This folder is empty. Drop files here, or use + New.' : 'This folder is empty.'}
      </p>
    );
  } else {
    body = (
      <div
        ref={grid}
        role="grid"
        aria-label={`Contents of ${target.name}`}
        aria-multiselectable="true"
        aria-rowcount={items.length}
        onFocus={rows.onFocus}
        data-selecting={chosen.length > 0 ? '' : undefined}
        className={view.layout === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3 max-md:grid-cols-2' : '@container flex flex-col'}
      >
        {items.map((item) => (
          <ContentsRow
            key={item.id}
            item={item}
            spaceId={space.id}
            tenantSlug={tenant.slug}
            layout={view.layout}
            selected={selection.ids.has(item.id)}
            current={item.id === rows.reachable}
            renaming={renaming === item.id}
            canEdit={canEdit}
            touch={touch}
            on={events}
          />
        ))}
      </div>
    );
  }

  return (
    <section
      ref={root}
      aria-label="Contents"
      tabIndex={-1}
      className="flex min-h-56 flex-col gap-2 pb-24 outline-none"
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        if (!canEdit || isElsewhere(e.target as Element) || (e.target as Element).closest('button, a')) return;
        e.preventDefault();
        setMenu({ at: { x: e.clientX, y: e.clientY }, ids: null });
      }}
    >
      <div className="sticky top-12 z-10 bg-page py-1 md:top-11">{heading}</div>
      <p aria-live="polite" className="sr-only">
        {chosen.length > 0 ? `${chosen.length} selected` : ''}
      </p>
      {data && error && <ErrorNote error={error} />}
      {naming && (
        <div className="flex min-h-11 items-center gap-2 px-1">
          <span className="flex size-5 items-center justify-center text-lg text-muted">
            <FolderIcon />
          </span>
          <TitleInput
            title=""
            label="Name of the new folder"
            onSave={(name) => {
              onNaming(false);
              create.mutate(name);
            }}
            onCancel={() => onNaming(false)}
          />
        </div>
      )}
      {body}
      {menu?.ids && (
        <Menu
          label={menu.ids.length === 1 ? (items.find((i) => i.id === menu.ids![0])?.title ?? 'Actions') : `${menu.ids.length} items`}
          items={menuItems(menu.ids)}
          at={menu.at}
          onClose={() => setMenu(null)}
        />
      )}
      {menu && !menu.ids && <Menu label={`Add to ${target.name}`} items={newItems} at={menu.at} onClose={() => setMenu(null)} />}
      {shownDetails && (
        <DetailsPanel
          key={shownDetails.id}
          item={shownDetails}
          where={[space.name, ...(data?.path ?? []).map((p) => p.title)].join(' › ')}
          role={canEdit ? space.myRole : 'viewer'}
          onClose={() => setDetails(null)}
        />
      )}
      <input
        ref={versionInput}
        type="file"
        hidden
        aria-label="Choose the new version"
        onChange={(e) => {
          const [file] = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (file && versionOf.current) replace(versionOf.current, file, target);
        }}
      />
    </section>
  );
}

/** How many cards are in a line. */
function across(grid: HTMLElement | null): number {
  const rows = Array.from(grid?.children ?? []) as HTMLElement[];
  const next = rows.findIndex((r) => r.offsetTop !== rows[0]!.offsetTop);
  return Math.max(1, next < 0 ? rows.length : next);
}
