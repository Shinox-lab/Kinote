import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import type { SpaceResponse, TreeNode } from '@kinote/contracts';
import { startDrag } from '../../lib/dragItems.js';
import { realSpaces } from '../../lib/places.js';
import { useContentsActions } from '../../lib/useContentsActions.js';
import { useUploads } from '../../lib/useUploads.js';
import { loadExpanded, loadShowFiles, saveExpanded, saveShowFiles } from '../../lib/sidebar.js';
import { useFile, usePage, useRefresh, useSpaceTree, useSpaces, useWorkspace } from '../../lib/queries.js';
import { buildTree, canCreatePages, expandedFor, type TreeItem } from '../../lib/wiki.js';
import { api, errorMessage } from '../../lib/api.js';
import { canAdminister } from '../../lib/console.js';
import { createNamedPage } from '../../lib/newPage.js';
import { startWithTitleEdit } from '../../lib/pageUi.js';
import { BookIcon, ChevronDownIcon, ChevronRightIcon, MoreIcon, PlusIcon } from '../icons.js';
import { ItemIcon } from '../drive/ItemIcon.js';
import { useDropSpot } from '../drive/DropLayer.js';
import { AddMenu } from '../AddMenu.js';
import { DocumentLink } from '../DocumentLink.js';
import { AttentionDot } from './AttentionDot.js';
import { ConfirmDialog } from '../ui/ConfirmDialog.js';
import { Menu, MenuButton } from '../ui/Menu.js';
import { NewSpaceRow } from './NewSpaceRow.js';
import { TitleInput } from './TitleInput.js';
import { ROW, ROW_ACTIVE } from './NavRow.js';

/** The row being renamed, and the name it has now. */
type Renaming = { id: string; kind: 'page' | 'file'; title: string } | null;

/** A row its menu can act on, and where that opens: a page or file with its place, or a whole space. */
type MenuTarget = { id: string; title: string } & ({ kind: 'space' } | { kind: 'page' | 'file'; canRename: boolean; spaceId: string; parentId: string | null });
type OpenMenu = MenuTarget & { x: number; y: number };

/** One row of the tree. */
type Row = { id: string; kind: 'page' | 'file' };

const INDENT_PX = 12;
const ICON_BUTTON =
  'flex size-5 shrink-0 items-center justify-center rounded text-sm text-muted hover:bg-active';
/** Shown on row hover or when focus is inside the row, so it stays reachable by keyboard. */
const REVEAL =
  'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100';

/** What the tree does with a click, a right-click, a drag and a rename. */
interface TreeActions {
  /** The folder the open file is in, while files are not listed. */
  holds: string | null;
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
  /** Starts dragging a row, or every file picked out when it is one of them. */
  drag: (e: DragEvent, node: TreeNode, spaceId: string) => void;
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
  expanded,
  toggle,
  actions,
}: {
  item: TreeItem;
  depth: number;
  spaceId: string;
  tenantSlug: string;
  canAdd: boolean;
  expanded: ReadonlySet<string>;
  toggle: (id: string) => void;
  actions: TreeActions;
}) {
  const { node, children } = item;
  const open = expanded.has(node.id);
  const hasChildren = children.length > 0;
  const renaming = actions.renaming?.id === node.id;
  const selected = node.kind === 'file' && actions.selected.has(node.id);
  const lit = selected || actions.holds === node.id;
  // What is let go on a page goes into it; on a file, into the branch around it.
  const spot = useDropSpot(
    canAdd ? { spaceId, parentId: node.id, name: node.title } : null,
    canAdd ? `Add to ${node.title}` : `You can't add files to ${node.title}`,
    hasChildren && !open ? () => toggle(node.id) : undefined
  );
  return (
    <li {...(node.kind === 'page' ? spot : {})}>
      <div
        className="group flex items-center gap-0.5"
        style={{ paddingLeft: `${depth * INDENT_PX}px` }}
        data-file-id={node.kind === 'file' ? node.id : undefined}
        data-selected={selected ? 'true' : undefined}
      >
        {hasChildren ? (
          <Chevron open={open} label={`${open ? 'Collapse' : 'Expand'} ${node.title}`} onToggle={() => toggle(node.id)} />
        ) : (
          <span className="size-5 shrink-0" aria-hidden="true" />
        )}
        {renaming ? (
          <TitleInput
            title={actions.renaming!.title}
            file={node.kind === 'file'}
            onSave={(title) => actions.saveRename({ id: node.id, kind: node.kind, title })}
            onCancel={() => actions.setRenaming(null)}
          />
        ) : (
          <DocumentLink
            tenantSlug={tenantSlug}
            kind={node.kind}
            id={node.id}
            className={`${ROW} min-w-0 flex-1 ${lit ? 'bg-active' : ''}`}
            activeClassName={`${ROW_ACTIVE} min-w-0 flex-1`}
            draggable={canAdd}
            onDragStart={(e) => actions.drag(e, node, spaceId)}
            onClick={(e) => actions.click(e, node)}
            onContextMenu={(e) => {
              e.preventDefault();
              actions.openMenu(e, { id: node.id, kind: node.kind, title: node.title, canRename: canAdd, spaceId, parentId: node.parentId });
            }}
          >
            <ItemIcon item={{ ...node, isCollection: false }} />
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
  showFiles,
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
  showFiles: boolean;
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
  const { add } = useUploads();
  const items = nodes ? buildTree(showFiles ? nodes : nodes.filter((n) => n.kind === 'page')) : [];
  const canAdd = canCreatePages(space.myRole);
  const canArchive = space.myRole === 'admin';

  const spot = useDropSpot(canAdd ? { spaceId: space.id, parentId: null, name: space.name } : null, canAdd ? `Add to ${space.name}` : `You can't add files to ${space.name}`, open ? undefined : () => toggle(space.id));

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
    <li {...spot}>
      <div className="group flex items-center gap-0.5">
        <Chevron open={open} label={`${open ? 'Collapse' : 'Expand'} ${space.name}`} onToggle={() => toggle(space.id)} />
        <Link
          to="/w/$tenantSlug/s/$spaceSlug"
          params={{ tenantSlug, spaceSlug: space.slug }}
          onContextMenu={(e) => {
            if (!canArchive) return;
            e.preventDefault();
            actions.openMenu(e, { id: space.id, kind: 'space', title: space.name });
          }}
          className={`${ROW} min-w-0 flex-1`}
          activeOptions={{ exact: true, includeSearch: false }}
          activeProps={{ className: `${ROW_ACTIVE} min-w-0 flex-1`, 'aria-current': 'page' }}
        >
          <span className="flex size-5 shrink-0 items-center justify-center text-base text-muted" aria-hidden="true">
            <BookIcon />
          </span>
          <span className="truncate">{space.name}</span>
        </Link>
        {canAdd && (
          <AddMenu
            label={space.name}
            className={`${ICON_BUTTON} ${REVEAL}`}
            onNewPage={() => actions.createPage({ spaceId: space.id, parentId: null })}
            onFiles={(picked) => {
              if (!open) toggle(space.id);
              void add(picked, { spaceId: space.id, parentId: null, name: space.name });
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
            <li className="px-2 py-1 pl-8 text-xs text-muted">No folders or pages yet</li>
          )}
          {items.map((item) => (
            <PageNode
              key={item.node.id}
              item={item}
              depth={1}
              spaceId={space.id}
              tenantSlug={tenantSlug}
              canAdd={canAdd}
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
  // The document being read, a page or a file: its space opens and its row is revealed.
  const currentDocId = pageId ?? fileId;
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(tenant.id));
  const [renaming, setRenaming] = useState<Renaming>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [archiving, setArchiving] = useState<{ id: string; title: string } | null>(null);
  const contents = useContentsActions();
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [showFiles, setShowFiles] = useState(() => loadShowFiles());
  const treeList = useRef<HTMLUListElement>(null);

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

  const open = realSpaces(spaces).filter((s) => s.archivedAt === null);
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

  const rename = useMutation({
    mutationFn: (node: { id: string; kind: 'page' | 'file'; title: string }) =>
      node.kind === 'page' ? api.renamePage(node.id, node.title) : api.renameFile(node.id, node.title),
    onSuccess: (_res, node) => {
      void refresh('tree');
      void refresh('contents');
      void refresh(node.kind === 'page' ? 'page' : 'file');
    },
  });

  const createPage = useMutation({
    mutationFn: (where: { spaceId: string; parentId: string | null }) =>
      createNamedPage({ space_id: where.spaceId, parent_id: where.parentId, title: 'Untitled' }),
    onSuccess: (page, where) => {
      startWithTitleEdit(page.id);
      void refresh('tree', where.spaceId);
      void refresh('contents', where.spaceId);
      void navigate({ to: '/w/$tenantSlug/p/$pageId', params: { tenantSlug: tenant.slug, pageId: page.id } });
    },
  });

  const actions: TreeActions = {
    holds: showFiles || file === undefined || fileId === undefined ? null : file.parentId,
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
    drag: (e, node, spaceId) => {
      const ids = node.kind === 'file' && selected.has(node.id) ? [...selected] : [node.id];
      startDrag(e, {
        items: ids.map((id) => ({ id, title: node.title })),
        // Files picked out in several branches have no one place they come from.
        from: ids.length === 1 ? { spaceId, parentId: node.parentId } : null,
      });
    },
  };

  if (open.length === 0) return null;
  return (
    <>
      <div className="flex items-center justify-between px-2 pb-1 pt-4">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Spaces</h2>
        <div className="flex items-center gap-0.5">
          <MenuButton
            label="Sidebar options"
            title="Sidebar options"
            right
            className={ICON_BUTTON}
            items={[
              {
                label: showFiles ? 'Hide files in the sidebar' : 'Show files in the sidebar',
                onSelect: () => {
                  setShowFiles(!showFiles);
                  setSelected(new Set());
                  saveShowFiles(!showFiles);
                },
              },
            ]}
          >
            <MoreIcon />
          </MenuButton>
          {canAdminister(role) && !creatingSpace && (
            <button type="button" aria-label="New space" title="New space" className={ICON_BUTTON} onClick={() => setCreatingSpace(true)}>
              <PlusIcon />
            </button>
          )}
        </div>
      </div>
      {(rename.error ?? createPage.error) && (
        <p role="alert" className="px-2 pb-1 text-xs text-danger">
          {errorMessage(rename.error ?? createPage.error)}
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
            showFiles={showFiles}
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
        <Menu
          label={menu.title}
          at={{ x: menu.x, y: menu.y }}
          onClose={() => setMenu(null)}
          items={
            menu.kind === 'space'
              ? [{ label: 'Archive space…', danger: true, onSelect: () => setArchiving(menu) }]
              : [
                  ...(menu.canRename
                    ? [
                        { label: 'Rename', onSelect: () => setRenaming({ id: menu.id, kind: menu.kind, title: menu.title }) },
                        { label: 'Move to…', onSelect: () => void contents.askMoveOne(menu) },
                      ]
                    : []),
                  { label: 'Copy link', onSelect: () => void contents.copyLink(menu) },
                  ...(menu.canRename ? [{ label: 'Delete', danger: true, apart: true, onSelect: () => void contents.removeOne(menu) }] : []),
                ]
          }
        />
      )}
      {archiving && (
        <ConfirmDialog
          title={`Archive “${archiving.title}”?`}
          label="Archive space"
          onClose={() => setArchiving(null)}
          run={async () => {
            await api.archiveSpace(archiving.id);
            for (const part of ['spaces', 'tree', 'contents', 'updates', 'reviews', 'recent']) void refresh(part);
          }}
        >
          It leaves the sidebar. Everything in it must be deleted first.
        </ConfirmDialog>
      )}
    </>
  );
}
