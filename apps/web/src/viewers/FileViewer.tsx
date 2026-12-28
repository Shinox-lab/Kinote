import { Suspense, lazy, type ComponentType } from 'react';
import type { FileVersion, UploadFileResponse } from '@kinote/contracts';
import { Loading } from '../components/ui.js';
import { tooBigToPreview, viewerFor, type ViewerKind } from '../lib/viewers.js';
import { DownloadCard } from './DownloadCard.js';
import { ViewerBoundary } from './ViewerBoundary.js';
import { useFileBytes } from '../lib/useFileBytes.js';
import { useThumbnail } from '../lib/useThumbnail.js';
import { PICTURE } from './picture.js';

/** What every viewer gets: the bytes, the version they belong to, the place to open, and optional editing. */
export interface ViewerProps {
  bytes: ArrayBuffer;
  version: FileVersion;
  fileId?: string;
  page?: number;
  onSave?: (file: File) => Promise<UploadFileResponse>;
  onDirtyChange?: (dirty: boolean) => void;
  onEditingChange?: (editing: boolean) => void;
}

// Every viewer is its own chunk: its code (and the library behind it) loads only when a file of its type is opened.
const TextViewer = lazy(() => import('./TextViewer.js'));
const ImageViewer = lazy(() => import('./ImageViewer.js'));
const MarkdownViewer = lazy(() => import('./MarkdownViewer.js'));
const DocxViewer = lazy(() => import('./DocxViewer.js'));
const CsvViewer = lazy(() => import('./CsvViewer.js'));
const XlsxViewer = lazy(() => import('./XlsxViewer.js'));
const PdfViewer = lazy(() => import('./PdfViewer.js'));
const PptxViewer = lazy(() => import('./PptxViewer.js'));
const MediaViewer = lazy(() => import('./MediaViewer.js'));

const VIEWERS: Partial<Record<ViewerKind, ComponentType<ViewerProps>>> = {
  text: ({ bytes }) => <TextViewer bytes={bytes} />,
  code: ({ bytes }) => <TextViewer bytes={bytes} mono />,
  markdown: ({ bytes, fileId }) => <MarkdownViewer bytes={bytes} fileId={fileId} />,
  pdf: ({ bytes, page }) => <PdfViewer bytes={bytes} page={page} />,
  csv: ({ bytes, version }) => <CsvViewer bytes={bytes} name={version.fileName} />,
  xlsx: ({ bytes, version, page, onSave, onDirtyChange, onEditingChange }) => (
    <XlsxViewer
      bytes={bytes}
      version={version}
      page={page}
      onSave={onSave}
      onDirtyChange={onDirtyChange}
      onEditingChange={onEditingChange}
    />
  ),
  docx: ({ bytes, version }) => <DocxViewer bytes={bytes} versionId={version.id} />,
  image: ({ bytes, version }) => <ImageViewer bytes={bytes} mimeType={version.mimeType} name={version.fileName} />,
};

/** Until the file is here: a picture shows its small one, so opening it is not a blank screen. */
function Waiting({ version }: { version: FileVersion }) {
  const url = useThumbnail(version.thumbnail === 'ready' && version.mimeType.startsWith('image/') ? version.id : null, 640);
  if (!url) return <Loading what="preview" />;
  return <div className="flex justify-center"><img src={url} alt={version.fileName} className={PICTURE} /></div>;
}

function Bytes({
  version,
  fileId,
  kind,
  page,
  onSave,
  onDirtyChange,
  onEditingChange,
}: {
  version: FileVersion;
  fileId?: string;
  kind: ViewerKind;
  page?: number;
  onSave?: (file: File) => Promise<UploadFileResponse>;
  onDirtyChange?: (dirty: boolean) => void;
  onEditingChange?: (editing: boolean) => void;
}) {
  const { data, error, isPending } = useFileBytes(version.id);
  const View = VIEWERS[kind];
  if (isPending) return <Waiting version={version} />;
  if (error || !data || !View) return <DownloadCard version={version} reason="This file can't be previewed." />;
  return (
    <View
      bytes={data.bytes}
      version={version}
      fileId={fileId}
      page={page}
      onSave={onSave}
      onDirtyChange={onDirtyChange}
      onEditingChange={onEditingChange}
    />
  );
}

/**
 * The preview of one file version: the viewer for its type, loaded on demand, inside a boundary
 * that falls back to a download when the file cannot be read (corrupt, too slow, too big).
 */
export function FileViewer({
  version,
  fileId,
  page,
  onSave,
  onDirtyChange,
  onEditingChange,
}: {
  version: FileVersion;
  /** The file it is a version of: pictures a Markdown file names are looked for in that file's folder. */
  fileId?: string;
  page?: number;
  onSave?: (file: File) => Promise<UploadFileResponse>;
  onDirtyChange?: (dirty: boolean) => void;
  onEditingChange?: (editing: boolean) => void;
}) {
  const kind = viewerFor(version.mimeType, version.sizeBytes);
  const fallback = <DownloadCard version={version} reason="This file can't be previewed." />;
  if (kind === 'download') {
    return (
      <DownloadCard
        version={version}
        reason={tooBigToPreview(version.sizeBytes) ? 'This file is too large to preview here.' : 'There is no preview for this type of file.'}
      />
    );
  }
  return (
    // Keyed by version: another version starts from a clean viewer.
    <ViewerBoundary key={version.id} fallback={fallback}>
      <Suspense fallback={<Waiting version={version} />}>
        {kind === 'pptx' ? (
          <PptxViewer versionId={version.id} page={page} />
        ) : kind === 'audio' || kind === 'video' ? (
          <MediaViewer version={version} kind={kind} />
        ) : (
          <Bytes
            version={version}
            fileId={fileId}
            kind={kind}
            page={page}
            onSave={onSave}
            onDirtyChange={onDirtyChange}
            onEditingChange={onEditingChange}
          />
        )}
      </Suspense>
    </ViewerBoundary>
  );
}
