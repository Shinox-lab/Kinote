import { useRef, useState, type ReactNode } from 'react';
import { documentHref } from '../../lib/documentLink.js';
import { formatBytes, publishedVersionId } from '../../lib/fileUi.js';
import { PICTURE_ACCEPT, isPictureName } from '../../lib/picture.js';
import { useFile, useSpaces, useWorkspace } from '../../lib/queries.js';
import { useContentsActions } from '../../lib/useContentsActions.js';
import { usePreview } from '../../lib/usePreview.js';
import { useUploads } from '../../lib/useUploads.js';
import { viewerFor } from '../../lib/viewers.js';
import { FileViewer } from '../../viewers/FileViewer.js';
import { FileTypeTile } from '../FileTypeTile.js';
import { MoreIcon } from '../icons.js';
import { Button } from '../ui.js';
import { MenuButton, type MenuItem } from '../ui/Menu.js';
import { PictureView, type PictureProps } from './PictureView.js';
import { useEditorPlace } from './place.js';

export interface EmbedProps extends PictureProps {
  documentId: string;
  name: string;
  error: string;
  open: boolean;
}

/** A file in the text that is no picture, or one that can't be shown now: its type, its name, and a line about it. */
function Card({ name, mimeType, bad = false, line, href, onOpen, children, below }: { name: string; mimeType?: string; bad?: boolean; line: string; href?: string; onOpen?: () => void; children?: ReactNode; below?: ReactNode }) {
  const words = (
    <>
      <FileTypeTile name={name} mimeType={mimeType} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{name}</span>
        <span className={`block truncate text-xs ${bad ? 'text-danger' : 'text-muted'}`}>{line}</span>
      </span>
    </>
  );
  return (
    <div className="my-2 w-full overflow-hidden rounded-lg border border-line bg-surface" contentEditable={false} data-file-embed>
      <div className="flex items-center gap-1 pr-2">
        {href ? (
          <a
            href={href}
            className="flex min-w-0 flex-1 items-center gap-3 p-3 no-underline! hover:bg-hover"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              onOpen?.();
            }}
          >
            {words}
          </a>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-3 p-3">{words}</div>
        )}
        {children}
      </div>
      {below}
    </div>
  );
}

/**
 * A file shown in a page's text: a picture as a picture, any other file as a card that can show its contents. The block
 * always points at the file, so it follows renames, versions and access.
 */
export function FileEmbedView({ props, edit }: { props: EmbedProps; edit: { update: (props: Partial<EmbedProps>) => void; remove: () => void; choose: () => void; now: () => EmbedProps | null } | null }) {
  const { documentId, name, error } = props;
  const { tenant } = useWorkspace();
  const { data: spaces = [] } = useSpaces();
  const actions = useContentsActions();
  const { show } = usePreview();
  const { add } = useUploads();
  const place = useEditorPlace();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // For who reads: opened on their own screen only.
  const [opened, setOpened] = useState<boolean | null>(null);
  const { data: file, error: loadError, isPending } = useFile(documentId || undefined);

  if (!documentId) return <Card name={name || 'File'} bad={error !== ''} line={error || 'Uploading…'} />;
  if (!file) {
    if (isPending && !loadError && isPictureName(name)) return <div role="status" aria-label="Loading picture" className="my-1 h-40 w-full max-w-md animate-pulse rounded-md bg-hover" data-file-embed />;
    return <Card name={name || 'File'} line={isPending && !loadError ? 'Loading file…' : 'File unavailable'} />;
  }
  const role = spaces.find((s) => s.id === file.spaceId)?.myRole ?? null;
  if (file.archivedAt !== null) {
    return (
      <Card name={file.title} line="This file is in Trash">
        {role !== null && role !== 'viewer' && (
          <Button variant="secondary" onClick={() => void actions.restore([file.id])}>
            Restore
          </Button>
        )}
      </Card>
    );
  }
  const shownId = publishedVersionId(file, role);
  const version = [file.latestVersion, file.publishedVersion, file.indexedVersion].find((v) => v?.id === shownId) ?? null;
  if (!version) return <Card name={file.title} line="Nothing published yet" />;

  const kind = viewerFor(version.mimeType, version.sizeBytes);
  const open = () => show(file.id);
  /** A new file takes this one's place here; the old one stays where it is, and on other pages. */
  const replace = async (chosen: File) => {
    if (!edit || !place) return;
    setBusy(true);
    const went = await add([chosen], { spaceId: place.spaceId, parentId: place.pageId, name: 'This page' }, {
      onResult: (_, result) => {
        setBusy(false);
        // Taken out of the text, or changed by someone else, while it uploaded: the new file is in the contents all the same.
        if (result && 'documentId' in result && edit.now()?.documentId === documentId) edit.update({ documentId: result.documentId, name: result.title });
      },
    });
    if (!went) setBusy(false);
  };
  const more: MenuItem[] = [
    { label: 'Open', apart: true, onSelect: open },
    ...(place ? [{ label: 'Replace', onSelect: () => picker.current?.click() }] : []),
    { label: 'Download', onSelect: () => void actions.download([{ id: file.id, kind: 'file', title: file.title, itemsInside: 0, versionId: version.id }]) },
    { label: 'Remove from text', apart: true, onSelect: () => edit?.remove() },
  ];
  const chooser = edit && (
    <input
      ref={picker}
      type="file"
      hidden
      aria-label="Choose another file"
      accept={kind === 'image' ? PICTURE_ACCEPT : undefined}
      onChange={(e) => {
        const [chosen] = Array.from(e.target.files ?? []);
        e.target.value = '';
        if (chosen) void replace(chosen);
      }}
    />
  );
  const href = documentHref(tenant.slug, 'file', file.id);
  const line = busy ? 'Uploading…' : formatBytes(version.sizeBytes);
  const menu = (items: MenuItem[]) =>
    edit && (
      <MenuButton label={`File ${file.title}`} title="More" right items={items} className="flex size-8 shrink-0 items-center justify-center rounded-md text-lg text-muted hover:bg-hover hover:text-fg max-md:size-11">
        <MoreIcon />
      </MenuButton>
    );

  if (kind === 'image') {
    return (
      <>
        {chooser}
        <PictureView
          // Another picture starts afresh, even after one that could not be shown.
          key={version.id}
          version={version}
          title={file.title}
          picture={props}
          update={edit && edit.update}
          choose={() => edit?.choose()}
          onOpen={open}
          more={more}
          busy={busy}
          broken={
            <Card name={file.title} mimeType={version.mimeType} line="This picture can't be shown" href={href} onOpen={open}>
              {menu(more)}
            </Card>
          }
        />
      </>
    );
  }

  const showing = kind !== 'download' && (opened ?? props.open);
  return (
    <>
      {chooser}
      <Card
        name={file.title}
        mimeType={version.mimeType}
        line={line}
        href={href}
        onOpen={open}
        below={
          showing && (
            <div className="max-h-[32rem] overflow-auto border-t border-line bg-page">
              <FileViewer version={version} fileId={file.id} />
            </div>
          )
        }
      >
        {kind !== 'download' && (
          <button
            type="button"
            aria-expanded={showing}
            className="h-8 shrink-0 rounded-md px-2.5 text-sm text-accent-text hover:bg-hover max-md:h-11"
            onClick={() => (edit ? edit.update({ open: !showing }) : setOpened(!showing))}
          >
            {showing ? 'Hide preview' : 'Show preview'}
          </button>
        )}
        {menu(more.map((m, i) => (i === 0 ? { ...m, apart: false } : m)))}
      </Card>
    </>
  );
}
