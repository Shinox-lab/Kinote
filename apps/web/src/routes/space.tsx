import { useEffect, useState } from 'react';
import { Navigate, useParams } from '@tanstack/react-router';
import { useSpaces, useWorkspace } from '../lib/queries.js';
import { canCreatePages } from '../lib/wiki.js';
import { itemMenu } from '../lib/itemMenu.js';
import { TITLE } from '../lib/pageUi.js';
import { usePlaceActs } from '../lib/usePlaceActs.js';
import { DidNotOpen } from '../components/NotHere.js';
import { MoreMenu } from '../components/ui/MoreMenu.js';
import { AppTopBar } from '../components/AppTopBar.js';
import { ErrorNote, Loading } from '../components/ui.js';
import { Crumbs } from '../components/drive/Crumbs.js';
import { useDropSpot } from '../components/drive/DropLayer.js';
import { FolderContents } from '../components/drive/FolderContents.js';
import { NewMenu, useNewItems } from '../components/drive/NewMenu.js';

/** `/w/$tenantSlug/s/$spaceSlug`: a space opens as a folder: what is at its top level. */
export function SpacePage() {
  const { tenant } = useWorkspace();
  const { spaceSlug } = useParams({ from: '/w/$tenantSlug/s/$spaceSlug' });
  const { data: spaces, error, isPending } = useSpaces();
  const space = spaces?.find((s) => s.slug === spaceSlug);
  const [naming, setNaming] = useState(false);
  useEffect(() => setNaming(false), [spaceSlug]);
  const canEdit = space !== undefined && space.archivedAt === null && canCreatePages(space.myRole ?? undefined);
  const target = canEdit ? { spaceId: space.id, parentId: null, name: space.name } : null;
  const spot = useDropSpot(target, target ? `Add to ${target.name}` : `You can't add files to ${space?.name ?? 'this space'}`);
  const fresh = useNewItems(target, () => setNaming(true));
  const placeActs = usePlaceActs(space);

  if (isPending) return <Loading what="space" />;
  if (error) return <ErrorNote error={error} />;
  if (!space) return <DidNotOpen what="space" error={null} />;

  // What needs a place is on Home.
  if (space.kind === 'inbox') return <Navigate to="/w/$tenantSlug" params={{ tenantSlug: tenant.slug }} replace />;

  return (
    <div {...spot} className="flex min-h-[calc(100vh-6rem)] flex-col gap-3">
      <AppTopBar
        title={space.name}
        crumbs={<Crumbs spaceId={space.id} id={null} title={space.name} />}
        right={
          <>
            <NewMenu items={fresh.items} name={space.name} />
            <MoreMenu label="Space actions" items={itemMenu(placeActs)} />
          </>
        }
      />
      {fresh.inputs}
      <header className="flex flex-col gap-1 pt-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className={`min-w-0 break-words ${TITLE}`}>{space.name}</h1>
          {space.archivedAt !== null && <span className="rounded-full bg-hover px-2 py-0.5 text-xs text-muted">Archived</span>}
        </div>
        {space.internal && <p className="text-sm text-muted">Only your team can read this space. The booking bot cannot.</p>}
      </header>
      <FolderContents key={space.id} space={space} parentId={null} folder={null} hasText={false} canEdit={canEdit} newItems={fresh.items} naming={naming} onNaming={setNaming} />
    </div>
  );
}
