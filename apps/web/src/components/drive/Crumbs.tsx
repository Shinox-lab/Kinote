import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import type { TreeNode } from '@kinote/contracts';
import { canCreatePages, ancestorIds } from '../../lib/wiki.js';
import { useSpaces, useSpaceTree, useWorkspace } from '../../lib/queries.js';
import { useDropSpot } from './DropLayer.js';

const CRUMB = 'min-w-0 max-w-[12rem] truncate rounded px-1 py-0.5 text-muted hover:bg-hover hover:text-fg';

/** One step of the path. Files and dragged rows can be let go on it. */
function Crumb({ place, canAdd, first, children }: { place: { spaceId: string; parentId: string | null; name: string }; canAdd: boolean; first?: boolean; children: ReactNode }) {
  const spot = useDropSpot(canAdd ? place : null, canAdd ? `Add to ${place.name}` : `You can't add files to ${place.name}`);
  return (
    <li className="flex min-w-0 items-center gap-0.5" {...spot}>
      {!first && (
        <span aria-hidden="true" className="shrink-0 text-muted">
          /
        </span>
      )}
      {children}
    </li>
  );
}

/** The place a page or file is in, for a phone, where the bar has room for its own name only. */
export function WayUp({ spaceId, parentId }: { spaceId: string; parentId: string | null }) {
  const { tenant } = useWorkspace();
  const { data: spaces = [] } = useSpaces();
  const { data: tree } = useSpaceTree(parentId === null ? undefined : spaceId);
  const space = spaces.find((s) => s.id === spaceId);
  const folder = parentId === null ? undefined : tree?.nodes.find((n) => n.id === parentId);
  const name = folder?.title ?? space?.name;
  if (!space || !name) return null;
  const className = 'flex min-h-11 min-w-0 items-center gap-1 self-start text-sm text-muted md:hidden';
  const words = (
    <>
      <span aria-hidden="true">‹</span>
      <span className="truncate">{name}</span>
    </>
  );
  const params = { tenantSlug: tenant.slug };
  if (folder) {
    return (
      <Link to="/w/$tenantSlug/p/$pageId" params={{ ...params, pageId: folder.id }} className={className}>
        {words}
      </Link>
    );
  }
  return space.kind === 'inbox' ? (
    <Link to="/w/$tenantSlug" params={params} className={className}>
      {words}
    </Link>
  ) : (
    <Link to="/w/$tenantSlug/s/$spaceSlug" params={{ ...params, spaceSlug: space.slug }} className={className}>
      {words}
    </Link>
  );
}

/** Where a page or file is: its space, the folders above it, then its own name. A space alone is just its name. */
export function Crumbs({ spaceId, id, title }: { spaceId: string; id: string | null; title: string }) {
  const { tenant } = useWorkspace();
  const { data: spaces = [] } = useSpaces();
  const { data: tree } = useSpaceTree(id === null ? undefined : spaceId);
  const space = spaces.find((s) => s.id === spaceId);
  const nodes = new Map((tree?.nodes ?? []).map((n) => [n.id, n]));
  const above = id === null ? [] : ancestorIds(tree?.nodes ?? [], id).map((a) => nodes.get(a)).filter((n): n is TreeNode => n !== undefined);
  const unplaced = space?.kind === 'inbox';
  const canAdd = space !== undefined && !unplaced && space.archivedAt === null && canCreatePages(space.myRole ?? undefined);
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 text-sm">
      <ol className="flex min-w-0 items-center gap-0.5">
        {space && id !== null && (
          <Crumb first place={{ spaceId, parentId: null, name: space.name }} canAdd={canAdd}>
            {unplaced ? (
              <Link to="/w/$tenantSlug" params={{ tenantSlug: tenant.slug }} className={CRUMB}>
                {space.name}
              </Link>
            ) : (
              <Link to="/w/$tenantSlug/s/$spaceSlug" params={{ tenantSlug: tenant.slug, spaceSlug: space.slug }} className={CRUMB}>
                {space.name}
              </Link>
            )}
          </Crumb>
        )}
        {above.map((p) => (
          <Crumb key={p.id} place={{ spaceId, parentId: p.id, name: p.title }} canAdd={canAdd}>
            <Link to="/w/$tenantSlug/p/$pageId" params={{ tenantSlug: tenant.slug, pageId: p.id }} className={CRUMB}>
              {p.title}
            </Link>
          </Crumb>
        ))}
        <li className="flex min-w-0 items-center gap-0.5">
          {id !== null && (space || above.length > 0) && (
            <span aria-hidden="true" className="shrink-0 text-muted">
              /
            </span>
          )}
          <span aria-current="page" className="min-w-0 max-w-[18rem] truncate px-1 py-0.5 font-medium text-fg">
            {title}
          </span>
        </li>
      </ol>
    </nav>
  );
}
