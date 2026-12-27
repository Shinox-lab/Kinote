import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { FileDetails, SpaceResponse } from '@kinote/contracts';
import { api, errorMessage } from '../lib/api.js';
import type { FileControls } from '../lib/fileUi.js';
import { useWorkspace } from '../lib/queries.js';
import { useContentsActions } from '../lib/useContentsActions.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import { MoreIcon } from './icons.js';
import { TitleInput } from './sidebar/TitleInput.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';
import { Dialog } from './ui/Dialog.js';
import { MenuButton, type MenuItem } from './ui/Menu.js';
import { useToast } from './ui/toast.js';

/**
 * What can be done with a file, on its own screen, as `controls` allows. Uploading a new version opens the hidden picker in
 * the page; `onChanged` fetches the file again.
 */
export function FileMenu({
  file,
  spaces,
  controls,
  onReplace,
  onDownload,
  onChanged,
}: {
  file: FileDetails;
  spaces: SpaceResponse[];
  controls: FileControls;
  onReplace: () => void;
  /** The phone puts Download in this menu; the desktop keeps it in the top bar. */
  onDownload?: () => void;
  onChanged: () => void;
}) {
  const { tenant } = useWorkspace();
  const navigate = useNavigate();
  const actions = useContentsActions();
  const toast = useToast();
  const phone = useMediaQuery('(max-width: 767px)');
  const [asking, setAsking] = useState<'rename' | 'withdraw' | null>(null);
  const space = spaces.find((s) => s.id === file.spaceId);
  const close = () => setAsking(null);

  const attempt = (call: () => Promise<unknown>) => async () => {
    try {
      await call();
    } catch (err) {
      toast.show({ text: errorMessage(err), bad: true });
    } finally {
      onChanged();
    }
  };
  const readAgain = attempt(() => api.retryVersion(file.latestVersion!.id));
  const leave = () =>
    file.parentId
      ? void navigate({ to: '/w/$tenantSlug/p/$pageId', params: { tenantSlug: tenant.slug, pageId: file.parentId } })
      : space && void navigate({ to: '/w/$tenantSlug/s/$spaceSlug', params: { tenantSlug: tenant.slug, spaceSlug: space.slug } });

  const all: (MenuItem | false)[] = [
    phone && controls.download && onDownload !== undefined && { label: 'Download', onSelect: onDownload },
    controls.replace && { label: 'Rename', onSelect: () => setAsking('rename') },
    controls.move && { label: 'Move to…', onSelect: () => void actions.askMoveOne(file) },
    file.archivedAt === null && { label: 'Copy link', onSelect: () => void actions.copyLink({ id: file.id, kind: 'file' }) },
    controls.replace && { label: 'Upload new version', onSelect: onReplace },
    controls.retry && file.latestVersion !== null && { label: 'Try reading it again', onSelect: () => void readAgain() },
    controls.indexAgain && file.latestVersion !== null && { label: 'Put back in search', onSelect: () => void readAgain() },
    controls.withdraw && { label: 'Take out of search…', onSelect: () => setAsking('withdraw') },
    controls.restore && { label: 'Restore', onSelect: () => void actions.restore([file.id]) },
    controls.dismissRemoval && { label: 'Remove it here too', onSelect: () => void attempt(() => api.dismissRemoval(file.id))() },
    controls.archive && { label: 'Delete', danger: true, apart: true, onSelect: () => void actions.removeOne(file, leave) },
  ];
  const items = all.filter((item) => item !== false);
  if (items.every((i) => i.label === 'Copy link')) return null;

  return (
    <>
      <MenuButton
        label="File actions"
        title="File actions"
        right
        items={items}
        className="flex size-8 items-center justify-center rounded-md text-lg text-muted hover:bg-hover max-md:size-11"
      >
        <MoreIcon />
      </MenuButton>
      {asking === 'rename' && (
        <Dialog title="Rename file" onClose={close}>
          <TitleInput
            title={file.title}
            file
            onCancel={close}
            onSave={(title) => {
              close();
              void actions.rename({ id: file.id, kind: 'file' }, title);
            }}
          />
        </Dialog>
      )}
      {asking === 'withdraw' && (
        <ConfirmDialog title="Take this file out of search?" label="Take out of search" run={() => api.withdrawFile(file.id).then(onChanged)} onClose={close}>
          Search and answers stop using it. The file and its history stay.
        </ConfirmDialog>
      )}
    </>
  );
}
