import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { FileDetails, SpaceResponse } from '@kinote/contracts';
import { api, errorMessage } from '../lib/api.js';
import type { FileControls } from '../lib/fileUi.js';
import { useWorkspace } from '../lib/queries.js';
import { itemMenu } from '../lib/itemMenu.js';
import { usePlaceActs } from '../lib/usePlaceActs.js';
import { useContentsActions } from '../lib/useContentsActions.js';
import { TitleInput } from './sidebar/TitleInput.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';
import { Dialog } from './ui/Dialog.js';
import { MoreMenu } from './ui/MoreMenu.js';
import { useToast } from './ui/toast.js';

/**
 * What can be done with a file, on its own screen, as `controls` allows. Uploading a new version opens the hidden picker in
 * the page; `onChanged` fetches the file again.
 */
export function FileMenu({
  file,
  spaces,
  controls,
  acts,
  onReplace,
  onDownload,
  onChanged,
}: {
  file: FileDetails;
  spaces: SpaceResponse[];
  controls: FileControls;
  onReplace: () => void;
  /** Its panels. */
  acts?: Pick<Parameters<typeof itemMenu>[0], 'details' | 'history'>;
  /** The version that is shown. */
  /** Absent when there is no version this person can have. */
  onDownload?: () => void;
  onChanged: () => void;
}) {
  const { tenant } = useWorkspace();
  const navigate = useNavigate();
  const actions = useContentsActions();
  const toast = useToast();
  const [asking, setAsking] = useState<'rename' | 'withdraw' | null>(null);
  const space = spaces.find((s) => s.id === file.spaceId);
  const placeActs = usePlaceActs(space);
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

  const live = file.archivedAt === null;
  const items = itemMenu({
    ...acts,
    // A file has no text to capture into.
    ...(live ? { search: placeActs.search } : {}),
    rename: controls.replace && (() => setAsking('rename')),
    move: controls.move && (() => void actions.askMoveOne(file)),
    download: controls.download && onDownload,
    copyLink: live && (() => void actions.copyLink({ id: file.id, kind: 'file' })),
    newVersion: controls.replace && onReplace,
    readAgain: controls.retry && file.latestVersion !== null && (() => void readAgain()),
    putBack: controls.indexAgain && file.latestVersion !== null && (() => void readAgain()),
    withdraw: controls.withdraw && (() => setAsking('withdraw')),
    restore: controls.restore && (() => void actions.restore([file.id])),
    dismiss: controls.dismissRemoval && (() => void attempt(() => api.dismissRemoval(file.id))()),
    delete: controls.archive && (() => void actions.removeOne(file, leave)),
  });

  return (
    <>
      <MoreMenu label="File actions" items={items} />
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
