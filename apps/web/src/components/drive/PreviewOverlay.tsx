import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from '@tanstack/react-router';
import { itemActions, loadView, sortContents, type ItemAction } from '../../lib/drive.js';
import { useContents, useFile, useSpaces, useWorkspace } from '../../lib/queries.js';
import { useContentsActions } from '../../lib/useContentsActions.js';
import { itemMenu } from '../../lib/itemMenu.js';
import { openPanel, togglePanel, usePanel } from '../../lib/panel.js';
import { useTabTitle } from '../../lib/tabTitle.js';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { useFocusTrap } from '../../lib/useFocusTrap.js';
import { useShownVersion } from '../../lib/useShownVersion.js';
import { useUploads } from '../../lib/useUploads.js';
import { usePreview } from '../../lib/usePreview.js';
import { FileViewer } from '../../viewers/FileViewer.js';
import { FileTypeTile } from '../FileTypeTile.js';
import { ItemPanel } from '../ItemPanel.js';
import { ChevronRightIcon, CloseIcon } from '../icons.js';
import { TitleInput } from '../sidebar/TitleInput.js';
import { ErrorNote, Loading } from '../ui.js';
import { MoreMenu } from '../ui/MoreMenu.js';
import { useDropSpot } from './DropLayer.js';

const BUTTON = 'flex h-8 shrink-0 items-center rounded-md px-2.5 text-sm text-fg hover:bg-hover max-md:h-11';
const ROUND = 'flex size-8 shrink-0 items-center justify-center rounded-md text-lg text-muted hover:bg-hover hover:text-fg max-md:size-11';

/**
 * A file over the screen it was opened from. The arrows go to the next one in the order of its folder; Space, Esc and Back
 * close it. Inside the file itself the keys are the file's own: a film plays, a sheet scrolls.
 */
export function PreviewOverlay({ fileId }: { fileId: string }) {
  const { tenant } = useWorkspace();
  const { data: spaces = [] } = useSpaces();
  const { show, close } = usePreview();
  const navigate = useNavigate();
  const actions = useContentsActions();
  const { replace } = useUploads();
  const { data: file, error, isPending } = useFile(fileId);
  const { role, shown } = useShownVersion(file);
  useTabTitle(file?.title);
  const { data: folder } = useContents(file?.spaceId, file?.parentId ?? null, { enabled: file !== undefined && file.archivedAt === null });
  const [renaming, setRenaming] = useState(false);
  const panel = usePanel(fileId);
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const space = spaces.find((s) => s.id === file?.spaceId);
  const { by, dir } = loadView();
  const files = sortContents(folder?.items ?? [], by, dir).filter((i) => i.kind === 'file');
  const at = files.findIndex((i) => i.id === fileId);
  const item = at < 0 ? null : files[at]!;
  const parent = folder?.path.at(-1) ?? null;
  const here = file && { spaceId: file.spaceId, parentId: file.parentId, folder: parent?.title ?? null };
  const canAdd = role !== null && role !== 'viewer' && space?.archivedAt === null;
  const spot = useDropSpot(
    canAdd && file ? { spaceId: file.spaceId, parentId: file.parentId, name: parent?.title ?? space!.name } : null,
    canAdd ? 'Add next to this file' : `You can't add files to ${parent?.title ?? space?.name ?? 'this folder'}`
  );

  useFocusTrap(root, true, close);
  // The whole of it has the focus, not its first button: the arrows work at once.
  useEffect(() => {
    root.current?.focus();
    setRenaming(false);
  }, [fileId]);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const go = (step: 1 | -1) => {
    const next = at < 0 ? undefined : files[at + step];
    if (!next) return;
    // The panel goes along to the next file.
    if (panel) openPanel(next.id, panel.tab);
    show(next.id);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as Element;
    if (e.ctrlKey || e.metaKey || e.altKey || target.closest('[data-viewer], input, [role="menu"], aside')) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      go(e.key === 'ArrowRight' ? 1 : -1);
    } else if (e.key === ' ' && !target.closest('button, a')) {
      e.preventDefault();
      close();
    }
  };

  const act = (action: ItemAction) => {
    if (!item || !here) return;
    if (action === 'open') void navigate({ to: '/w/$tenantSlug/f/$fileId', params: { tenantSlug: tenant.slug, fileId }, search: {} });
    else if (action === 'download') void actions.download([item]);
    else if (action === 'details') openPanel(fileId, 'details');
    else if (action === 'rename') setRenaming(true);
    else if (action === 'move') actions.askMove([item], here);
    else if (action === 'copyLink') void actions.copyLink(item);
    else if (action === 'newVersion') picker.current?.click();
    else if (action === 'delete') {
      const next = files[at + 1] ?? files[at - 1];
      actions.remove([item], () => (next ? show(next.id) : close()));
    }
  };
  // On a phone the bar has room for ⋯ and Close only; elsewhere these three are beside them.
  const phone = useMediaQuery('(max-width: 767px)');
  const inBar: ItemAction[] = ['open', 'download', 'details'];
  const menu = item
    ? itemMenu(Object.fromEntries(itemActions([item], canAdd ? role : 'viewer').filter((a) => phone || !inBar.includes(a)).map((a) => [a, () => act(a)])))
    : [];

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={file ? `Preview of ${file.title}` : 'Preview'}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      {...spot}
      // The bar and the file stay in full view beside Details.
      className="fixed inset-0 right-(--panel-room) z-[45] flex flex-col bg-page outline-none"
    >
      <header className="flex min-h-12 items-center gap-1 border-b border-line px-3">
        {file && <FileTypeTile name={file.title} mimeType={shown?.mimeType} size={20} />}
        <div className="min-w-0 flex-1 px-2">
          {renaming && item ? (
            <TitleInput
              title={item.title}
              file
              onCancel={() => setRenaming(false)}
              onSave={(title) => {
                setRenaming(false);
                void actions.rename(item, title);
              }}
            />
          ) : (
            <h2 className="truncate text-sm font-medium">{file?.title ?? ''}</h2>
          )}
        </div>
        {files.length > 1 && at >= 0 && (
          <div className="flex items-center text-xs text-muted">
            <button type="button" aria-label="Previous file" title="Previous file (←)" disabled={at === 0} className={`${ROUND} disabled:opacity-30`} onClick={() => go(-1)}>
              <span className="rotate-180">
                <ChevronRightIcon />
              </span>
            </button>
            <span className="tabular-nums max-md:hidden">
              {at + 1} of {files.length}
            </span>
            <button type="button" aria-label="Next file" title="Next file (→)" disabled={at === files.length - 1} className={`${ROUND} disabled:opacity-30`} onClick={() => go(1)}>
              <ChevronRightIcon />
            </button>
          </div>
        )}
        {shown && file && (
          <button type="button" className={`${BUTTON} max-md:hidden`} onClick={() => void actions.download([{ id: file.id, kind: 'file', title: file.title, itemsInside: 0, versionId: shown.id }])}>
            Download
          </button>
        )}
        {item && (
          <button type="button" aria-expanded={panel !== null} className={`${BUTTON} max-md:hidden`} onClick={() => togglePanel(fileId, panel?.tab ?? 'details')}>
            Details
          </button>
        )}
        <Link to="/w/$tenantSlug/f/$fileId" params={{ tenantSlug: tenant.slug, fileId }} search={{}} className={`${BUTTON} max-md:hidden`}>
          Open full page
        </Link>
        {item && <MoreMenu label={`Actions for ${item.title}`} items={menu} />}
        <button type="button" aria-label="Close preview" title="Close (Esc)" className={ROUND} onClick={close}>
          <CloseIcon />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto bg-file-mat p-3 md:p-6">
        <div data-viewer className="mx-auto max-w-5xl">
          {file && shown ? (
            <FileViewer key={shown.id} version={shown} fileId={file.id} />
          ) : isPending ? (
            <Loading what="preview" />
          ) : error ? (
            <ErrorNote error={error} />
          ) : (
            <p className="py-16 text-center text-sm text-muted">Nothing has been published yet.</p>
          )}
        </div>
      </div>
      {file && <ItemPanel id={file.id} kind="file" title={file.title} />}
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="Choose the new version"
        onChange={(e) => {
          const [chosen] = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (chosen && item && here) replace(item, chosen, { ...here, name: parent?.title ?? space!.name });
        }}
      />
    </div>,
    document.body
  );
}
