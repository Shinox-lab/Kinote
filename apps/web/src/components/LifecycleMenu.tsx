import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { PageDetails, SpaceResponse } from '@kinote/contracts';
import { api, errorMessage } from '../lib/api.js';
import { itemMenu } from '../lib/itemMenu.js';
import { usePlaceActs } from '../lib/usePlaceActs.js';
import { useContentsActions } from '../lib/useContentsActions.js';
import { useWorkspace } from '../lib/queries.js';
import type { PageControls } from '../lib/wiki.js';
import { TitleInput } from './sidebar/TitleInput.js';
import { Button } from './ui.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';
import { Dialog } from './ui/Dialog.js';
import { MoreMenu } from './ui/MoreMenu.js';
import { useToast } from './ui/toast.js';

/**
 * What can be done with the page itself, as `controls` allows for the person's role; for a page in Trash, bringing it
 * back. The same on its own screen and beside a list. `onChanged` runs after each, so the page is fetched again.
 */
export function LifecycleMenu({
  page,
  spaces,
  controls,
  acts,
  onGone,
  onChanged,
}: {
  page: PageDetails;
  spaces: SpaceResponse[];
  controls: PageControls;
  /** What the screen itself offers: its panels. */
  acts?: Pick<Parameters<typeof itemMenu>[0], 'details' | 'comments' | 'history'>;
  /** After it was deleted; else its folder opens. */
  onGone?: () => void;
  onChanged: () => void;
}) {
  const { tenant } = useWorkspace();
  const navigate = useNavigate();
  const actions = useContentsActions();
  const toast = useToast();
  const [asking, setAsking] = useState<'rename' | 'uncollection' | 'withdraw' | null>(null);
  const space = spaces.find((s) => s.id === page.spaceId);
  const placeActs = usePlaceActs(space, page.id);
  const close = () => setAsking(null);

  if (controls.restorePage && page.archivedAt !== null) {
    return (
      <Button variant="secondary" onClick={() => void actions.restore([page.id])}>
        Restore
      </Button>
    );
  }

  const leave = () =>
    page.parentId
      ? void navigate({ to: '/w/$tenantSlug/p/$pageId', params: { tenantSlug: tenant.slug, pageId: page.parentId } })
      : space && void navigate({ to: '/w/$tenantSlug/s/$spaceSlug', params: { tenantSlug: tenant.slug, spaceSlug: space.slug } });
  const collect = async () => {
    try {
      await api.createCollection(page.id);
      onChanged();
    } catch (err) {
      toast.show({ text: errorMessage(err), bad: true });
    }
  };
  const updateSearch = async () => {
    try {
      await api.snapshot(page.id);
      toast.show({ text: 'Saved. Search has it in a moment.' });
    } catch (err) {
      toast.show({ text: errorMessage(err), bad: true });
    } finally {
      onChanged();
    }
  };
  const live = page.archivedAt === null;
  const items = itemMenu({
    ...acts,
    ...(live ? placeActs : {}),
    rename: controls.move && (() => setAsking('rename')),
    move: controls.move && (() => void actions.askMoveOne(page)),
    download: live && (() => void actions.download([{ id: page.id, kind: 'page', title: page.title, itemsInside: 0, versionId: null }])),
    copyLink: () => void actions.copyLink({ id: page.id, kind: 'page' }),
    // Where a reviewer has to agree, sending it for review is the way into search.
    updateSearch: controls.updateSearch && (() => void updateSearch()),
    // Pages in the Inbox are one person's: they can't be collections.
    collection: controls.move && !page.collection && space?.kind !== 'inbox' && (() => void collect()),
    uncollection: controls.move && page.collection !== null && (() => setAsking('uncollection')),
    withdraw: controls.withdraw && (() => setAsking('withdraw')),
    delete: controls.archive && (() => void actions.removeOne(page, onGone ?? leave)),
  });

  return (
    <>
      <MoreMenu label="Page actions" items={items} />
      {asking === 'rename' && (
        <Dialog title="Rename page" onClose={close}>
          <TitleInput
            title={page.title}
            onCancel={close}
            onSave={(title) => {
              close();
              void actions.rename({ id: page.id, kind: 'page' }, title);
            }}
          />
        </Dialog>
      )}
      {asking === 'uncollection' && (
        <ConfirmDialog title="Turn this back into a page?" label="Turn back into a page" run={() => api.removeCollection(page.id).then(onChanged)} onClose={close}>
          Its sub-pages lose these fields. Their values are kept but no longer shown, searched or used.
        </ConfirmDialog>
      )}
      {asking === 'withdraw' && (
        <ConfirmDialog title="Take this page out of search?" label="Take out of search" run={() => api.withdrawPage(page.id).then(onChanged)} onClose={close}>
          Search and answers stop using it. The page and its history stay.
        </ConfirmDialog>
      )}
    </>
  );
}
