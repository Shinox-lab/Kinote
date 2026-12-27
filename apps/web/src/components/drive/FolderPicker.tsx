import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueries } from '@tanstack/react-query';
import type { TreeNode } from '@kinote/contracts';
import { api } from '../../lib/api.js';
import { recentPlaces, rememberPlace, writableSpaces, type Place } from '../../lib/places.js';
import { useContents, useRefresh, useSpaces, useWorkspace } from '../../lib/queries.js';
import { ancestorIds } from '../../lib/wiki.js';
import { BookIcon, ChevronRightIcon, FolderIcon } from '../icons.js';
import { Button, ErrorNote, Loading } from '../ui.js';
import { Dialog } from '../ui/Dialog.js';

export type { Place };

const ROW = 'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-hover';
const HEADING = 'px-2 pb-1 pt-3 text-xs font-medium text-muted';
const FOUND_MOST = 30;

/**
 * Chooses a place: search, places used lately, then spaces and folders to walk through. Only places the person may put
 * things in are offered, and never one of `without` or anything inside it.
 */
export function FolderPicker({
  title,
  action,
  start = null,
  without = [],
  same,
  note,
  busy = false,
  error,
  onPick,
  onClose,
}: {
  title: string;
  /** The button, e.g. "Move here". */
  action: string;
  /** Where to begin; null for the list of spaces. */
  start?: Place | null;
  without?: readonly string[];
  /** A place that is no choice because the things are there already. */
  same?: { spaceId: string; parentId: string | null };
  /** What choosing this place would mean, said before it is chosen. */
  note?: (place: Place) => ReactNode;
  busy?: boolean;
  error?: unknown;
  onPick: (place: Place) => void;
  onClose: () => void;
}) {
  const { tenant } = useWorkspace();
  const { data: allSpaces } = useSpaces();
  const refresh = useRefresh();
  const spaces = useMemo(() => writableSpaces(allSpaces), [allSpaces]);
  const [at, setAt] = useState<Place | null>(start);
  const [query, setQuery] = useState('');
  const [naming, setNaming] = useState<string | null>(null);
  const hidden = useMemo(() => new Set(without), [without]);
  const { data: here, error: hereError } = useContents(at?.spaceId, at?.parentId ?? null);

  const words = query.trim().toLowerCase();
  const trees = useQueries({
    queries: spaces.map((s) => ({ queryKey: ['t', tenant.id, 'tree', s.id], queryFn: () => api.spaceTree(s.id), enabled: words !== '' })),
  });
  const found: Place[] =
    words === ''
      ? []
      : spaces.flatMap((s, i) => {
          const nodes: TreeNode[] = trees[i]?.data?.nodes ?? [];
          const title = new Map(nodes.map((n) => [n.id, n.title]));
          const pages = nodes
            .filter((n) => n.kind === 'page' && n.title.toLowerCase().includes(words))
            .map((n) => ({ n, above: ancestorIds(nodes, n.id) }))
            .filter(({ n, above }) => !hidden.has(n.id) && !above.some((id) => hidden.has(id)))
            .map(({ n, above }) => ({ spaceId: s.id, parentId: n.id, name: n.title, within: [s.name, ...[...above].reverse().map((id) => title.get(id) ?? '')].join(' › ') }));
          return [...(s.name.toLowerCase().includes(words) ? [{ spaceId: s.id, parentId: null, name: s.name, within: '' }] : []), ...pages];
        });
  const recent = recentPlaces(tenant.id).filter((p) => spaces.some((s) => s.id === p.spaceId) && !(p.parentId && hidden.has(p.parentId)));

  const go = (place: Place | null) => {
    setAt(place);
    setQuery('');
    setNaming(null);
  };
  const create = useMutation({
    mutationFn: (name: string) => api.createFolder({ space_id: at!.spaceId, parent_id: at!.parentId, name }),
    onSuccess: (made) => {
      go({ spaceId: at!.spaceId, parentId: made.id, name: made.title, within: at!.within ? `${at!.within} › ${at!.name}` : at!.name });
      void refresh('tree');
      void refresh('contents');
    },
  });

  const placeRow = (p: Place) => (
    <li key={`${p.spaceId}:${p.parentId}`}>
      <button type="button" className={ROW} onClick={() => go(p)}>
        <span className="text-base text-muted">{p.parentId ? <FolderIcon /> : <BookIcon />}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{p.name}</span>
          {p.within && <span className="block truncate text-xs text-muted">{p.within}</span>}
        </span>
        <ChevronRightIcon className="text-muted" />
      </button>
    </li>
  );
  const space = at ? spaces.find((s) => s.id === at.spaceId) : undefined;
  const folders = (here?.items ?? []).filter((i) => i.kind === 'page' && !hidden.has(i.id));
  const isSame = at !== null && same !== undefined && same.spaceId === at.spaceId && same.parentId === at.parentId;
  const why = at && !isSame ? note?.(at) : null;

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          {at && naming === null && words === '' && (
            <button type="button" className="mr-auto rounded px-1 text-sm font-medium text-accent-text hover:underline" onClick={() => setNaming('')}>
              New folder here
            </button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!at || busy || isSame || words !== '' || naming !== null}
            onClick={() => {
              rememberPlace(tenant.id, at!);
              onPick(at!);
            }}
          >
            {action}
          </Button>
        </>
      }
    >
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search for a folder"
        placeholder="Search for a folder"
        className="w-full rounded-md border border-line bg-page px-3 py-2 text-sm placeholder:text-muted"
      />
      <ErrorNote error={error ?? create.error} />
      <div className="min-h-56">
        {words !== '' ? (
          <ul aria-label="Found" className="pt-2">
            {found.slice(0, FOUND_MOST).map(placeRow)}
            {found.length === 0 && <li className="px-2 py-2 text-sm text-muted">{trees.some((t) => t.isLoading) ? 'Searching…' : 'No folder by that name.'}</li>}
          </ul>
        ) : at === null ? (
          <>
            {recent.length > 0 && (
              <>
                <h3 className={HEADING}>Recent</h3>
                <ul aria-label="Recent">{recent.map(placeRow)}</ul>
              </>
            )}
            <h3 className={HEADING}>Spaces</h3>
            <ul aria-label="Spaces">{spaces.map((s) => placeRow({ spaceId: s.id, parentId: null, name: s.name, within: '' }))}</ul>
            {allSpaces && spaces.length === 0 && <p className="px-2 py-2 text-sm text-muted">There is no space you can add to.</p>}
          </>
        ) : (
          <>
            <nav aria-label="Where you are" className="flex flex-wrap items-center gap-1 pt-3 text-sm">
              {[
                { key: 'all', label: 'All spaces', place: null as Place | null },
                { key: at.spaceId, label: space?.name ?? at.within.split(' › ')[0] ?? at.name, place: { spaceId: at.spaceId, parentId: null, name: space?.name ?? at.name, within: '' } },
                ...(at.parentId ? (here?.path ?? [{ id: at.parentId, title: at.name }]) : []).map((p, i, path) => ({
                  key: p.id,
                  label: p.title,
                  place: { spaceId: at.spaceId, parentId: p.id, name: p.title, within: [space?.name ?? '', ...path.slice(0, i).map((x) => x.title)].join(' › ') },
                })),
              ].map((crumb, i, all) => (
                <span key={crumb.key} className="flex min-w-0 items-center gap-1">
                  {i > 0 && <ChevronRightIcon className="text-muted" />}
                  {i === all.length - 1 ? (
                    <span aria-current="location" className="truncate font-medium">
                      {crumb.label}
                    </span>
                  ) : (
                    <button type="button" className="truncate rounded px-1 text-accent-text hover:underline" onClick={() => go(crumb.place)}>
                      {crumb.label}
                    </button>
                  )}
                </span>
              ))}
            </nav>
            {naming !== null && (
              <form
                className="flex gap-2 pt-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (naming.trim() !== '') create.mutate(naming.trim());
                }}
              >
                <input
                  autoFocus
                  aria-label="Name of the new folder"
                  value={naming}
                  maxLength={200}
                  onChange={(e) => setNaming(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-line bg-page px-3 py-1.5 text-sm"
                />
                <Button type="submit" disabled={create.isPending || naming.trim() === ''}>
                  Create
                </Button>
                <Button variant="secondary" onClick={() => setNaming(null)}>
                  Cancel
                </Button>
              </form>
            )}
            {hereError ? (
              <ErrorNote error={hereError} />
            ) : !here ? (
              <div className="pt-3">
                <Loading what="folders" />
              </div>
            ) : (
              <ul aria-label={`Folders in ${at.name}`} className="pt-1">
                {folders.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className={ROW}
                      onClick={() => go({ spaceId: at.spaceId, parentId: f.id, name: f.title, within: at.within ? `${at.within} › ${at.name}` : at.name })}
                    >
                      <span className="text-base text-muted">
                        <FolderIcon />
                      </span>
                      <span className="min-w-0 flex-1 truncate">{f.title}</span>
                      <ChevronRightIcon className="text-muted" />
                    </button>
                  </li>
                ))}
                {folders.length === 0 && <li className="px-2 py-2 text-sm text-muted">No folders in here.</li>}
              </ul>
            )}
            {isSame ? <p className="pt-3 text-sm text-muted">This is where it is now.</p> : why && <div className="pt-3 text-sm text-muted">{why}</div>}
          </>
        )}
      </div>
    </Dialog>
  );
}
