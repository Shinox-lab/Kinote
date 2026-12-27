import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { PageDetails, SpaceResponse } from '@kinote/contracts';
import { api, errorMessage } from '../lib/api.js';
import { useContentsActions } from '../lib/useContentsActions.js';
import { useWorkspace } from '../lib/queries.js';
import type { PageControls } from '../lib/wiki.js';
import { MoreIcon } from './icons.js';
import { TitleInput } from './sidebar/TitleInput.js';
import { Button } from './ui.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';
import { Dialog } from './ui/Dialog.js';
import { MenuButton, type MenuItem } from './ui/Menu.js';
import { useToast } from './ui/toast.js';

/**
 * What can be done with the page itself, as `controls` allows for the person's role; for a page in Trash, bringing it
 * back. `onChanged` runs after each, so the page is fetched again.
 */
export function LifecycleMenu({
  page,
  spaces,
  controls,
  onChanged,
}: {
  page: PageDetails;
  spaces: SpaceResponse[];
  controls: PageControls;
  onChanged: () => void;
}) {
  const { tenant } = useWorkspace();
  const navigate = useNavigate();
  const actions = useContentsActions();
  const toast = useToast();
  const [asking, setAsking] = useState<'rename' | 'uncollection' | 'withdraw' | null>(null);
  const space = spaces.find((s) => s.id === page.spaceId);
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
  const all: (MenuItem | false)[] = [
    controls.move && { label: 'Rename', onSelect: () => setAsking('rename') },
    controls.move && { label: 'Move to…', onSelect: () => void actions.askMoveOne(page) },
    page.archivedAt === null && { label: 'Download', onSelect: () => void actions.download([{ id: page.id, kind: 'page', title: page.title, itemsInside: 0, inText: false, versionId: null }]) },
    { label: 'Copy link', onSelect: () => void actions.copyLink({ id: page.id, kind: 'page' }) },
    // Pages in the Inbox are one person's: they can't be collections.
    controls.move && !page.collection && space?.kind !== 'inbox' && { label: 'Turn into a collection', onSelect: () => void collect() },
    controls.move && page.collection !== null && { label: 'Turn back into a page…', onSelect: () => setAsking('uncollection') },
    controls.withdraw && { label: 'Take out of search…', onSelect: () => setAsking('withdraw') },
    controls.archive && { label: 'Delete', danger: true, apart: true, onSelect: () => void actions.removeOne(page, leave) },
  ];
  // Someone who can only read has no use for a menu with a link in it: the address bar has that.
  if (!controls.move && !controls.withdraw && !controls.archive) return null;

  return (
    <>
      <MenuButton
        label="Page actions"
        title="Page actions"
        right
        items={all.filter((item) => item !== false)}
        className="flex size-8 items-center justify-center rounded-md text-lg text-muted hover:bg-hover max-md:size-11"
      >
        <MoreIcon />
      </MenuButton>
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
