import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import type { FileVersion } from '@kinote/contracts';
import { api, errorMessage } from '../lib/api.js';
import { saveVersion } from '../lib/download.js';
import { formatBytes } from '../lib/fileUi.js';
import { fileType } from '../lib/fileType.js';
import { fileState } from '../lib/states.js';
import { MIME } from '../lib/mime.js';
import { When } from '../components/When.js';
import { closePanel, openPanel, togglePanel, usePanel } from '../lib/panel.js';
import { useFileVersions, useRefresh, useWorkspace } from '../lib/queries.js';
import { mayReview } from '../lib/wiki.js';
import { useFileView } from '../lib/useFileView.js';
import { useShownVersion } from '../lib/useShownVersion.js';
import { TITLE } from '../lib/pageUi.js';
import { useUnsaved } from '../lib/useUnsaved.js';
import { AppTopBar } from '../components/AppTopBar.js';
import { Crumbs, WayUp } from '../components/drive/Crumbs.js';
import { FileMenu } from '../components/FileMenu.js';
import { FileTypeTile } from '../components/FileTypeTile.js';
import { ItemPanel } from '../components/ItemPanel.js';
import { NextStep, StateLine } from '../components/State.js';
import { FileViewer } from '../viewers/FileViewer.js';
import { TitleInput } from '../components/sidebar/TitleInput.js';
import { DidNotOpen } from '../components/NotHere.js';
import { Button, Loading } from '../components/ui.js';
import { useToast } from '../components/ui/toast.js';

/** `/w/$tenantSlug/f/$fileId`: a file: what it is, and the file itself. */
export function FilePage() {
  const { fileId } = useParams({ from: '/w/$tenantSlug/f/$fileId' });
  const search = useSearch({ from: '/w/$tenantSlug/f/$fileId' });
  const { tenant } = useWorkspace();
  const refresh = useRefresh();
  const toast = useToast();
  const [renaming, setRenaming] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  // The version GridCraft opened: kept on screen while it is open, so saving a new version doesn't close it.
  const [editingVersion, setEditingVersion] = useState<FileVersion | null>(null);
  const { file, error, isPending, spaces, space, controls } = useFileView(fileId);
  const { shown } = useShownVersion(file, search.v);
  const picker = useRef<HTMLInputElement>(null);
  const panel = usePanel(fileId);
  useEffect(() => closePanel, [fileId]);

  const archived = file ? file.archivedAt !== null : false;
  const { data: versions } = useFileVersions(file?.id ?? '', file !== undefined);
  const latest = versions?.[0];

  const changed = () => {
    void refresh('file');
    void refresh('tree');
    void refresh('archived');
    void refresh('updates');
    void refresh('reviews');
  };
  const failed = (err: unknown) => toast.show({ text: errorMessage(err), bad: true });
  const replace = useMutation({
    mutationFn: (form: FormData) => api.replaceFile(fileId, form),
    onSuccess: ({ unchanged, version }) =>
      toast.show({ text: unchanged ? 'That is the same file that is already here.' : `Saved as version ${version.number}. Its text is being read.` }),
    onError: failed,
    onSettled: changed,
  });
  const saveEditedFile = async (file: File) => {
    const form = new FormData();
    form.set('file', file, file.name);
    return replace.mutateAsync(form);
  };
  const retry = useMutation({
    mutationFn: (versionId: string) => api.retryVersion(versionId),
    onError: failed,
    onSettled: changed,
  });
  const save = useMutation({ mutationFn: () => saveVersion(shown!.id, shown!.fileName), onError: failed });
  const rename = useMutation({
    mutationFn: (title: string) => api.renameFile(fileId, title),
    onSuccess: () => {
      setRenaming(false);
      changed();
    },
    // The old title stays, and the message says why; click again to retry.
    onError: (err) => {
      setRenaming(false);
      failed(err);
    },
  });
  useEffect(() => {
    setRenaming(false);
    rename.reset();
    replace.reset();
    // A different file starts with its own title, not the one being edited.
  }, [fileId]);

  const { question: leaving } = useUnsaved(editorDirty, 'What you changed in the spreadsheet is lost.');

  useEffect(() => {
    setEditingVersion(null);
  }, [fileId, search.v]);
  const viewed = editingVersion ?? shown;

  useEffect(() => {
    setEditorDirty(false);
  }, [fileId, viewed?.id]);

  if (isPending) return <Loading what="file" />;
  if (error || !file || !controls) {
    return <DidNotOpen what="file" error={error} />;
  }

  const canReview = mayReview(space, file.latestVersion);
  const state = fileState(file, { reviewRequired: space?.reviewRequired ?? false, canEdit: controls.chunks });
  const again = (state?.next === 'tryAgain' && controls.retry) || (state?.next === 'putBack' && controls.indexAgain);
  const canEditSpreadsheet =
    controls.replace &&
    viewed !== null &&
    viewed.mimeType === MIME.xlsx &&
    (viewed.id === editingVersion?.id || viewed.id === file.latestVersion?.id);
  const olderSpreadsheet =
    controls.replace &&
    shown !== null &&
    shown.mimeType === MIME.xlsx &&
    file.latestVersion !== null &&
    file.latestVersion.mimeType === MIME.xlsx &&
    shown.id !== file.latestVersion.id;
  const type = fileType(file.title, shown?.mimeType ?? latest?.mimeType);

  return (
    <div className="flex flex-col gap-4">
      <AppTopBar
        title={file.title}
        crumbs={<Crumbs spaceId={file.spaceId} id={file.id} title={file.title} />}
        right={
          <>
            {shown && controls.download && (
              <Button
                variant="secondary"
                className="h-8 px-2.5 py-1 text-xs max-md:hidden"
                onClick={() => save.mutate()}
                disabled={save.isPending}
              >
                Download
              </Button>
            )}
            <Button variant="secondary" className="h-8 px-2.5 py-1 text-xs max-md:hidden" aria-expanded={panel !== null} onClick={() => togglePanel(fileId, panel?.tab ?? 'details')}>
              Details
            </Button>
            {space?.myRole && (
              <FileMenu
                file={file}
                spaces={spaces}
                controls={controls}
                acts={{ details: () => openPanel(fileId, 'details'), history: () => openPanel(fileId, 'history') }}
                onReplace={() => picker.current?.click()}
                onDownload={shown ? () => save.mutate() : undefined}
                onChanged={changed}
              />
            )}
          </>
        }
      />

      {leaving}
      <header className="flex flex-col gap-2 pt-3 max-md:pt-0">
        <WayUp spaceId={file.spaceId} parentId={file.parentId} />
        <FileTypeTile name={file.title} mimeType={shown?.mimeType ?? latest?.mimeType} />
        {renaming ? (
          <TitleInput
            title={file.title}
            file
            onCancel={() => setRenaming(false)}
            onSave={(title) => rename.mutate(title)}
            className={TITLE}
          />
        ) : (
          <h1 className={`min-w-0 break-words ${TITLE}`}>
            {controls.replace ? (
              <button
                type="button"
                title="Rename file"
                onClick={() => {
                  rename.reset();
                  setRenaming(true);
                }}
                className="block w-full max-w-full rounded px-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {file.title}
              </button>
            ) : (
              file.title
            )}
          </h1>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <StateLine state={state} label="File status">
            {again && file.latestVersion && (
              <NextStep label={state?.next === 'putBack' ? 'Put back in search' : 'Try again'} busy={retry.isPending} onClick={() => retry.mutate(file.latestVersion!.id)} />
            )}
            {file.latestVersion?.status === 'pending_review' && canReview && (
              <Link to="/w/$tenantSlug/reviews" params={{ tenantSlug: tenant.slug }} className="inline-flex items-center font-medium text-accent-text hover:underline max-md:min-h-11">
                Review
              </Link>
            )}
          </StateLine>
          {archived && <span className="rounded-full bg-hover px-2 py-0.5 text-fg">In Trash</span>}
          {shown && (
            <span>
              {type.label} · {formatBytes(shown.sizeBytes)}
              {latest && <> · uploaded <When iso={latest.createdAt} inText /></>}
            </span>
          )}
        </div>
      </header>

      {controls.managedBy && <p className="text-sm text-muted">Kept in sync by a source: replace it there.</p>}
      {controls.replace && (
        <input
          ref={picker}
          type="file"
          hidden
          aria-label="Choose the replacement file"
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = '';
            if (!chosen) return;
            const form = new FormData();
            form.set('file', chosen, chosen.name);
            replace.mutate(form);
          }}
        />
      )}

      <div className="min-w-0">
          {olderSpreadsheet && (
            <p className="mb-2 text-sm text-muted">Viewing an older version. Open the latest version to edit it.</p>
          )}
          {viewed ? (
            <section aria-label="Preview" className="rounded-lg bg-file-mat p-3 md:p-4">
              <FileViewer
                version={viewed}
                fileId={file.id}
                page={search.page}
                onSave={canEditSpreadsheet ? saveEditedFile : undefined}
                onDirtyChange={canEditSpreadsheet ? setEditorDirty : undefined}
                onEditingChange={canEditSpreadsheet ? (on) => setEditingVersion(on ? viewed : null) : undefined}
              />
            </section>
          ) : (
            <p className="rounded-lg bg-hover px-4 py-8 text-center text-sm text-muted">Nothing has been published yet.</p>
          )}
        </div>
      <ItemPanel id={file.id} kind="file" title={file.title} shownId={shown?.id ?? null} />
    </div>
  );
}
