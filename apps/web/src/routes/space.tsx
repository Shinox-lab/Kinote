import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from '@tanstack/react-router';
import { useSpaces, useWorkspace } from '../lib/queries.js';
import { canCreatePages } from '../lib/wiki.js';
import { AppTopBar } from '../components/AppTopBar.js';
import { ErrorNote, Loading } from '../components/ui.js';
import { Crumbs } from '../components/drive/Crumbs.js';
import { useDropSpot } from '../components/drive/DropLayer.js';
import { FolderContents } from '../components/drive/FolderContents.js';
import { NewMenu, useNewItems } from '../components/drive/NewMenu.js';
import { SearchHere } from '../components/drive/SearchHere.js';

/** `/w/$tenantSlug/s/$spaceSlug`: a space opens as a folder: what is at its top level. */
export function SpacePage() {
  const { tenant, partnerSignIn } = useWorkspace();
  const { spaceSlug } = useParams({ from: '/w/$tenantSlug/s/$spaceSlug' });
  const { data: spaces, error, isPending } = useSpaces();
  const space = spaces?.find((s) => s.slug === spaceSlug);
  const [naming, setNaming] = useState(false);
  useEffect(() => setNaming(false), [spaceSlug]);
  const canEdit = space !== undefined && space.archivedAt === null && canCreatePages(space.myRole ?? undefined);
  const target = canEdit ? { spaceId: space.id, parentId: null, name: space.name } : null;
  const spot = useDropSpot(target, target ? `Add to ${target.name}` : `You can't add files to ${space?.name ?? 'this space'}`);
  const fresh = useNewItems(target, () => setNaming(true));

  if (isPending) return <Loading what="space" />;
  if (error) return <ErrorNote error={error} />;
  if (!space) {
    return (
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">Space not found</h1>
        <p className="text-sm text-muted">There is no space called “{spaceSlug}” that you can open.</p>
        <Link to="/w/$tenantSlug" params={{ tenantSlug: tenant.slug }} className="text-sm font-medium text-accent-text underline">
          Back to the workspace
        </Link>
      </div>
    );
  }

  // What needs a place is on Home.
  if (space.kind === 'inbox') return <Navigate to="/w/$tenantSlug" params={{ tenantSlug: tenant.slug }} replace />;

  return (
    <div {...spot} className="flex min-h-[calc(100vh-6rem)] flex-col gap-3">
      <AppTopBar
        crumbs={<Crumbs spaceId={space.id} id={null} title={space.name} />}
        right={
          <>
            <SearchHere spaceId={space.id} />
            {canEdit && !partnerSignIn && (
              <Link
                to="/w/$tenantSlug/capture"
                params={{ tenantSlug: tenant.slug }}
                search={{ space: space.id }}
                className="rounded-md px-2 py-1 text-sm text-muted hover:bg-hover hover:text-fg max-md:hidden"
              >
                Capture here
              </Link>
            )}
            <NewMenu items={fresh.items} name={space.name} />
          </>
        }
      />
      {fresh.inputs}
      <header className="flex flex-col gap-1 pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words text-[26px] font-semibold leading-[1.12] tracking-[-0.024em] md:text-[2.125rem]">{space.name}</h1>
          {space.archivedAt !== null && <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-muted">Archived</span>}
        </div>
        {space.internal && <p className="text-sm text-muted">Only your team can read this space. The booking bot cannot.</p>}
      </header>
      <FolderContents key={space.id} space={space} parentId={null} folder={null} hasText={false} canEdit={canEdit} newItems={fresh.items} naming={naming} onNaming={setNaming} />
    </div>
  );
}
