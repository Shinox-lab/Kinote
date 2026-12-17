import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import type { SpaceResponse } from '@kinote/contracts';
import { isKnownIcon } from '../../lib/emoji.js';
import { FileTypeTile } from '../FileTypeTile.js';
import { useUploads } from '../../lib/useUploads.js';
import { loadExpanded, saveExpanded } from '../../lib/sidebar.js';
import { useFile, usePage, useRefresh, useSpaceTree, useSpaces, useWorkspace } from '../../lib/queries.js';
import { buildTree, canCreatePages, expandedFor, pasteParent, type TreeItem } from '../../lib/wiki.js';
import { api, errorMessage } from '../../lib/api.js';
import { canAdminister } from '../../lib/console.js';
import { createNamedPage } from '../../lib/newPage.js';
import { startWithTitleEdit } from '../../lib/pageUi.js';
import { BookIcon, ChevronDownIcon, ChevronRightIcon, InboxIcon, PageIcon, PlusIcon } from '../icons.js';
import { AddMenu } from '../AddMenu.js';
import { DocumentLink } from '../DocumentLink.js';
import { Confirm } from '../lifecycle.js';
import { AttentionDot } from './AttentionDot.js';
import { ContextMenu, ContextMenuItem } from './ContextMenu.js';
import { NewSpaceRow } from './NewSpaceRow.js';
import { TitleInput } from './TitleInput.js';
import { ROW, ROW_ACTIVE } from './NavRow.js';

/** The row being renamed, and the name it has now. */
type Renaming = { id: string; kind: 'page' | 'file'; title: string } | null;

/** A row the context menu can act on: a page, a file, or a whole space. */
type MenuTarget = {
  id: string;
  kind: 'page' | 'file' | 'space';
  title: string;
  canRename: boolean;
  canArchive: boolean;
  /** A space: the menu can open its archived list. */
  canSeeArchived?: boolean;
  slug?: string;
};

/** The row whose menu is open, and where the pointer was. */
type Menu = (MenuTarget & { x: number; y: number }) | null;

function archiveText(node: MenuTarget): string {
  if (node.kind === 'space') {
    return `“${node.title}” leaves the sidebar. Every document in the space must be archived first.`;
  }
  const page = node.kind === 'page' ? ' A page with live child pages cannot be archived.' : '';
  return `“${node.title}” leaves the tree and search.${page}`;
}

/** What is being dragged: one row, or every file selected when the drag started on one of them. */
interface Dragged {
  ids: string[];
  kind: 'page' | 'file';
}

/** One row of the tree. */
type Row = { id: string; kind: 'page' | 'file' };

/** The mime type the drag carries; the browser only lets the console read its own. */
const DRAG_TYPE = 'application/x-kinote-node';

const INDENT_PX = 12;
const ICON_BUTTON =
  'flex size-5 shrink-0 items-center justify-center rounded text-sm text-muted hover:bg-active';
/** Shown on row hover or when focus is inside the row, so it stays reachable by keyboard. */
const REVEAL =
  'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100';

/** What the drag carries, if it is ours. */
function readDragged(e: DragEvent): Dragged | null {
  const raw = e.dataTransfer.getData(DRAG_TYPE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Dragged;
    return parsed && Array.isArray(parsed.ids) && parsed.ids.every((id) => typeof id === 'string') ? parsed : null;
  } catch {
    return null;
  }
}

/** True while a document of ours is over the row. */
function carriesNode(e: DragEvent): boolean {
  return e.dataTransfer.types.includes(DRAG_TYPE);
}

/** What the tree does with a click, a right-click, a drag and a rename. */
interface TreeActions {
  /** The rows picked out by a modified click. */
  selected: ReadonlySet<string>;
  /** Selection on a modified click; a plain click lets the row open. */
  click: (e: MouseEvent<HTMLAnchorElement>, node: Row) => void;
  /** The row being renamed, if any. */
  renaming: Renaming;
  /** Starts a rename, or cancels it (null). */
  setRenaming: (r: Renaming) => void;
  /** Saves a new name for a row. */
  saveRename: (node: Row & { title: string }) => void;
  /** Makes a page there, named "Untitled", and opens it with its title in edit mode. */
  createPage: (where: { spaceId: string; parentId: string | null }) => void;
  /** Opens the row's menu where the pointer was. */
  openMenu: (e: MouseEvent, node: MenuTarget) => void;
  /** Moves the dragged document under (or into) the target. */
  drop: (e: DragEvent, target: { spaceId: string; parentId: string | null }) => void;
}

function Chevron({ open, label, onToggle }: { open: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" aria-label={label} aria-expanded={open} onClick={onToggle} className={ICON_BUTTON}>
      {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
    </button>
  );
}

function PageNode({
  item,
  depth,
  spaceId,
  tenantSlug,
  canAdd,
  canArchive,
  expanded,
  toggle,
  actions,
}: {
  item: TreeItem;
  depth: number;
  spaceId: string;
  tenantSlug: string;
  canAdd: boolean;
  canArchive: boolean;
  expanded: ReadonlySet<string>;
  toggle: (id: string) => void;
  actions: TreeActions;
}) {
  const { node, children } = item;
  const open = expanded.has(node.id);
  const hasChildren = children.length > 0;
  const renaming = actions.renaming?.id === node.id;
  const selected = node.kind === 'file' && actions.selected.has(node.id);
  // Only a page can hold children, so only a page row takes a drop.
  const takesDrop = node.kind === 'page';
  // Where files pasted on this row go: the page itself, or a file's folder.
  const pasteTo = pasteParent(node);
  return (
    <li>
      <div
        className="group flex items-center gap-0.5"
        style={{ paddingLeft: `${depth * INDENT_PX}px` }}
        data-file-id={node.kind === 'file' ? node.id : undefined}
        data-selected={selected ? 'true' : undefined}
        // Firefox dispatches a paste on the body, so the focused row carries its target for the
        // document listener in SpacesSection (Chrome targets the row itself).
        data-paste-space={canAdd ? spaceId : undefined}
        data-paste-parent={canAdd ? (pasteTo ?? '') : undefined}
        data-paste-open={canAdd ? (pasteTo ?? '') : undefined}
        onDragOver={(e) => {
          if (!takesDrop || !carriesNode(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => {
          // A file row takes no drop: the page stays where it is.
          e.stopPropagation();
          if (!takesDrop) return;
          actions.drop(e, { spaceId, parentId: node.id });
        }}
      >
        {hasChildren ? (
          <Chevron open={open} label={`${open ? 'Collapse' : 'Expand'} ${node.title}`} onToggle={() => toggle(node.id)} />
        ) : (
          <span className="size-5 shrink-0" aria-hidden="true" />
        )}
        {renaming ? (
          <TitleInput
            title={actions.renaming!.title}
            onSave={(title) => actions.saveRename({ id: node.id, kind: node.kind, title })}
            onCancel={() => actions.setRenaming(null)}
          />
        ) : (
          <DocumentLink
            tenantSlug={tenantSlug}
            kind={node.kind}
            id={node.id}
            className={`${ROW} min-w-0 flex-1 ${selected ? 'bg-active' : ''}`}
            activeClassName={`${ROW_ACTIVE} min-w-0 flex-1`}
            draggable={canAdd}
            onDragStart={(e) => {
              const ids = node.kind === 'file' && selected ? [...actions.selected] : [node.id];
              e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ ids, kind: node.kind }));
              e.dataTransfer.effectAllowed = 'move';
            }}
            onClick={(e) => actions.click(e, node)}
            onContextMenu={(e) => {
              if (!canAdd && !canArchive) return;
              e.preventDefault();
              actions.openMenu(e, {
                id: node.id,
                kind: node.kind,
                title: node.title,
                canRename: canAdd,
                canArchive,
              });
            }}
          >
            <span className="flex size-5 shrink-0 items-center justify-center text-base text-muted">
              {node.kind === 'file' ? (
                <FileTypeTile name={node.title} size={20} />
              ) : isKnownIcon(node.icon) ? (
                <span aria-hidden="true">{node.icon}</span>
              ) : (
                <PageIcon />
              )}
            </span>
            <span className="truncate">{node.title}</span>
            <span className="ml-auto flex items-center">
              <AttentionDot attention={node.attention} />
            </span>
          </DocumentLink>
        )}
        {canAdd && node.kind === 'page' && !renaming && (
          <button
            type="button"
            aria-label={`Add page to ${node.title}`}
            title="New page"
            className={`${ICON_BUTTON} ${REVEAL}`}
            onClick={() => actions.createPage({ spaceId, parentId: node.id })}
          >
            <PlusIcon />
          </button>
        )}
      </div>
      {open && hasChildren && (
        <ul className="flex flex-col gap-px">
          {children.map((child) => (
            <PageNode
              key={child.node.id}
              item={child}
              depth={depth + 1}
              spaceId={spaceId}
              tenantSlug={tenantSlug}
              canAdd={canAdd}
              canArchive={canArchive}
              expanded={expanded}
              toggle={toggle}
              actions={actions}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function SpaceNode({
  space,
  tenantSlug,
  open,
  active,
  isCurrent,
  currentPageId,
  expanded,
  toggle,
  reveal,
  actions,
}: {
  space: SpaceResponse;
  tenantSlug: string;
  open: boolean;
  /** The space's own screen is open. */
  active: boolean;
  isCurrent: boolean;
  currentPageId: string | undefined;
  expanded: ReadonlySet<string>;
  toggle: (id: string) => void;
  reveal: (ids: Set<string>) => void;
  actions: TreeActions;
}) {
  // The tree is fetched only once the space is opened; the space being read also polls.
  const { data, error, isPending } = useSpaceTree(space.id, { enabled: open, refetchOnFocus: true, poll: isCurrent });
  const nodes = data?.nodes;
  const { enqueue } = useUploads();
  const items = nodes ? buildTree(nodes) : [];
  const canAdd = canCreatePages(space.myRole);
  const canArchiveDocuments = space.myRole === 'admin';
  const canArchiveSpace = canArchiveDocuments && space.kind !== 'inbox';
  const canSeeArchived = space.myRole === 'admin' || space.kind === 'inbox';

  // Opening a page reveals it: its parents open once per page, and the person can close them again.
  const revealedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!nodes || currentPageId === undefined || revealedFor.current === currentPageId) return;
    if (!nodes.some((n) => n.id === currentPageId)) return;
    revealedFor.current = currentPageId;
    const next = expandedFor(nodes, currentPageId, expanded);
    if (next.size !== expanded.size) reveal(next);
  }, [nodes, currentPageId, expanded, reveal]);

  return (
    <li>
      <div
        className="group flex items-center gap-0.5"
        data-paste-space={canAdd ? space.id : undefined}
        data-paste-open={canAdd ? space.id : undefined}
        onDragOver={(e) => {
          if (!carriesNode(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
        }}
        onDrop={(e) => actions.drop(e, { spaceId: space.id, parentId: null })}
      >
        {/* The space row is a toggle, not a link: it opens and closes the tree. */}
        <button
          type="button"
          aria-label={`${open ? 'Collapse' : 'Expand'} ${space.name}`}
          aria-expanded={open}
          onClick={() => toggle(space.id)}
          onContextMenu={(e) => {
            if (!canArchiveSpace && !canSeeArchived) return;
            e.preventDefault();
            actions.openMenu(e, {
              id: space.id,
              kind: 'space',
              title: space.name,
              canRename: false,
              canArchive: canArchiveSpace,
              canSeeArchived,
              slug: space.slug,
            });
          }}
          className={`${ROW} min-w-0 flex-1 ${active ? ROW_ACTIVE : ''}`}
        >
          <span className="flex size-5 shrink-0 items-center justify-center text-base text-muted" aria-hidden="true">
            {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </span>
          <span className="flex size-5 shrink-0 items-center justify-center text-base text-muted" aria-hidden="true">
            {space.kind === 'inbox' ? <InboxIcon /> : <BookIcon />}
          </span>
          <span className="truncate">{space.name}</span>
        </button>
        {canAdd && (
          <AddMenu
            label={space.name}
            className={`${ICON_BUTTON} ${REVEAL}`}
            onNewPage={() => actions.createPage({ spaceId: space.id, parentId: null })}
            onFiles={(picked) => {
              if (!open) toggle(space.id);
              enqueue(picked, { spaceId: space.id, parentId: null });
            }}
          />
        )}
      </div>
      {open && (
        <ul className="flex flex-col gap-px">
          {isPending && <li className="px-2 py-1 pl-8 text-xs text-muted">Loading…</li>}
          {error && (
            <li role="alert" className="px-2 py-1 pl-8 text-xs text-danger">
              {errorMessage(error)}
            </li>
          )}
          {!isPending && !error && items.length === 0 && (
            <li className="px-2 py-1 pl-8 text-xs text-muted">No pages yet</li>
          )}
          {items.map((item) => (
            <PageNode
              key={item.node.id}
              item={item}
              depth={1}
              spaceId={space.id}
              tenantSlug={tenantSlug}
              canAdd={canAdd}
              canArchive={canArchiveDocuments}
              expanded={expanded}
              toggle={toggle}
              actions={actions}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** The Spaces part of the sidebar: every open space, each opening into its page tree. */
export function SpacesSection() {
  const { tenant, role } = useWorkspace();
  const { spaceSlug, pageId, fileId } = useParams({ strict: false });
  const navigate = useNavigate();
  const { data: spaces = [] } = useSpaces();
  const { data: page } = usePage(pageId);
  const { data: file } = useFile(fileId);
  const refresh = useRefresh();
  const { enqueue } = useUploads();
  // The document being read, a page or a file: its space opens and its row is revealed.
  const currentDocId = pageId ?? fileId;
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(tenant.id));
  const [renaming, setRenaming] = useState<Renaming>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [archiving, setArchiving] = useState<Menu>(null);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const treeList = useRef<HTMLUListElement>(null);
  const archiveDialog = useRef<HTMLDivElement>(null);

  useEffect(() => saveExpanded(tenant.id, expanded), [tenant.id, expanded]);

  // Escape drops the selection.
  useEffect(() => {
    if (selected.size === 0) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setSelected(new Set());
      anchor.current = null;
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [selected.size]);

  // The archive confirmation is a modal: Escape and a click outside dismiss it, and Cancel takes the focus
  // so a stray Enter cannot delete anything.
  useEffect(() => {
    if (!archiving) return;
    const buttons = archiveDialog.current?.querySelectorAll<HTMLButtonElement>('button');
    buttons?.[buttons.length - 1]?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setArchiving(null);
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [archiving]);

  const open = spaces.filter((s) => s.archivedAt === null);
  // The space being read: the page's, or the one named in the address.
  const currentSpaceId =
    pageId !== undefined ? page?.spaceId : fileId !== undefined ? file?.spaceId : open.find((s) => s.slug === spaceSlug)?.id;

  // Going to a page (or a space) opens its space once per visit, so the page is never hidden in a closed one;
  // the person can close it again, and the next page they go to opens it once more.
  const openedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    const visit = currentSpaceId === undefined ? undefined : `${currentSpaceId}:${currentDocId ?? ''}`;
    if (currentSpaceId === undefined || openedFor.current === visit) return;
    openedFor.current = visit;
    setExpanded((prev) => (prev.has(currentSpaceId) ? prev : new Set(prev).add(currentSpaceId)));
  }, [currentSpaceId, currentDocId]);

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  // Files pasted while a tree row has focus go under that row's folder. The listener is on the
  // document because Firefox reports a paste on the body, not on the focused link.
  useEffect(() => {
    function onPaste(e: ClipboardEvent) {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest?.('input, textarea, [contenteditable="true"]')) return;
      const row = active?.closest('[data-paste-space]') as HTMLElement | null;
      const spaceId = row?.dataset.pasteSpace;
      if (!row || !spaceId) return;
      e.preventDefault();
      enqueue(files, { spaceId, parentId: row.dataset.pasteParent || null, copy: true });
      const openId = row.dataset.pasteOpen;
      if (openId) setExpanded((prev) => (prev.has(openId) ? prev : new Set(prev).add(openId)));
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [enqueue]);

  const move = useMutation({
    mutationFn: async (target: Dragged & { spaceId: string; parentId: string | null }) => {
      const body = { target_space_id: target.spaceId, target_parent_id: target.parentId };
      for (const id of target.ids) {
        await (target.kind === 'page' ? api.movePage(id, body) : api.moveFile(id, body));
      }
    },
    onSuccess: () => {
      void refresh('tree');
    },
  });

  const rename = useMutation({
    mutationFn: (node: { id: string; kind: 'page' | 'file'; title: string }) =>
      node.kind === 'page' ? api.renamePage(node.id, node.title) : api.renameFile(node.id, node.title),
    onSuccess: (_res, node) => {
      void refresh('tree');
      void refresh(node.kind === 'page' ? 'page' : 'file');
    },
  });

  const createPage = useMutation({
    mutationFn: (where: { spaceId: string; parentId: string | null }) =>
      createNamedPage({ space_id: where.spaceId, parent_id: where.parentId, title: 'Untitled' }),
    onSuccess: (page, where) => {
      startWithTitleEdit(page.id);
      void refresh('tree', where.spaceId);
      void navigate({ to: '/w/$tenantSlug/p/$pageId', params: { tenantSlug: tenant.slug, pageId: page.id } });
    },
  });

  const actions: TreeActions = {
    selected,
    click: (e, node) => {
      const modified = e.metaKey || e.ctrlKey || e.altKey || e.shiftKey;
      // A plain click opens the row and starts over; the file it opens is the
      // anchor a later Shift-click extends from (the open row already looks
      // selected, so Shift from it is what people expect).
      if (!modified) {
        if (selected.size > 0) setSelected(new Set());
        anchor.current = node.kind === 'file' ? node.id : null;
        return;
      }
      // Pages keep the browser's modifier behaviour (a new tab); only files are picked.
      if (node.kind !== 'file') return;
      e.preventDefault();
      e.stopPropagation();
      const ids = Array.from(treeList.current?.querySelectorAll<HTMLElement>('[data-file-id]') ?? []).map(
        (row) => row.dataset.fileId!
      );
      const start = anchor.current ?? fileId ?? null;
      const from = start === null ? -1 : ids.indexOf(start);
      const to = ids.indexOf(node.id);
      if (e.shiftKey && from >= 0 && to >= 0) {
        setSelected(new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1)));
        return;
      }
      setSelected((prev) => {
        const next = new Set(prev);
        if (!next.delete(node.id)) next.add(node.id);
        return next;
      });
      anchor.current = node.id;
    },
    renaming,
    setRenaming,
    saveRename: (node) => {
      setRenaming(null);
      rename.mutate(node);
    },
    createPage: (where) => createPage.mutate(where),
    openMenu: (e, node) => {
      const at = e.currentTarget as HTMLElement | null;
      const box = at?.getBoundingClientRect();
      setMenu({
        ...node,
        // A keyboard menu (the Menu key) has no pointer position: the row's own place is used.
        x: e.clientX || (box?.left ?? 0),
        y: e.clientY || (box?.bottom ?? 0),
      });
    },
    drop: (e, target) => {
      if (!carriesNode(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const dragged = readDragged(e);
      if (!dragged) return;
      move.mutate({ ...dragged, ...target });
    },
  };

  if (open.length === 0) return null;
  return (
    <>
      <div className="flex items-center justify-between px-2 pb-1 pt-4">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Spaces</h2>
        {canAdminister(role) && !creatingSpace && (
          <button
            type="button"
            aria-label="New space"
            title="New space"
            className={ICON_BUTTON}
            onClick={() => setCreatingSpace(true)}
          >
            <PlusIcon />
          </button>
        )}
      </div>
      {(move.error ?? rename.error ?? createPage.error) && (
        <p role="alert" className="px-2 pb-1 text-xs text-danger">
          {errorMessage(move.error ?? rename.error ?? createPage.error)}
        </p>
      )}
      <ul ref={treeList} className="flex flex-col gap-px">
        {creatingSpace && (
          <li className="px-2 py-1">
            <NewSpaceRow
              onDone={(spaceId) => {
                setCreatingSpace(false);
                if (spaceId) setExpanded((prev) => new Set(prev).add(spaceId));
              }}
            />
          </li>
        )}
        {open.map((space) => (
          <SpaceNode
            key={space.id}
            space={space}
            tenantSlug={tenant.slug}
            open={expanded.has(space.id)}
            active={space.slug === spaceSlug}
            isCurrent={space.id === currentSpaceId}
            currentPageId={currentDocId}
            expanded={expanded}
            toggle={toggle}
            reveal={setExpanded}
            actions={actions}
          />
        ))}
      </ul>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} label={menu.title} onClose={() => setMenu(null)}>
          {menu.canRename && (
            <ContextMenuItem
              label="Rename"
              onSelect={() => {
                setRenaming({ id: menu.id, kind: menu.kind as 'page' | 'file', title: menu.title });
                setMenu(null);
              }}
            />
          )}
          {menu.kind === 'space' && menu.canSeeArchived && (
            <ContextMenuItem
              label="Archived…"
              onSelect={() => {
                setMenu(null);
                if (!menu.slug) return;
                void navigate({
                  to: '/w/$tenantSlug/s/$spaceSlug',
                  params: { tenantSlug: tenant.slug, spaceSlug: menu.slug },
                });
              }}
            />
          )}
          {menu.canArchive && (
            <ContextMenuItem
              label={menu.kind === 'space' ? 'Archive space…' : 'Archive…'}
              danger
              onSelect={() => {
                setArchiving(menu);
                setMenu(null);
              }}
            />
          )}
        </ContextMenu>
      )}
      {archiving && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
          onClick={() => setArchiving(null)}
        >
          <div
            ref={archiveDialog}
            role="dialog"
            aria-modal="true"
            aria-label={`Archive ${archiving.title}`}
            className="w-full max-w-sm rounded-lg border border-line bg-surface p-4 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="mb-3 text-sm font-medium">
              {archiving.kind === 'space' ? 'Archive space' : `Archive ${archiving.kind}`}
            </p>
            <Confirm
              text={archiveText(archiving)}
              label={archiving.kind === 'space' ? 'Archive space' : `Archive ${archiving.kind}`}
              run={async () => {
                const node = archiving;
                const result =
                  node.kind === 'space'
                    ? await api.archiveSpace(node.id)
                    : node.kind === 'page'
                      ? await api.archivePage(node.id)
                      : await api.archiveFile(node.id);
                setArchiving(null);
                void refresh('tree');
                void refresh('archived');
                void refresh('spaces');
                void refresh('updates');
                void refresh('reviews');
                void refresh('recent');
                if (node.kind !== 'space') void refresh(node.kind, node.id);
                return result;
              }}
              onCancel={() => setArchiving(null)}
            />
          </div>
        </div>
      )}
    </>
  );
}
