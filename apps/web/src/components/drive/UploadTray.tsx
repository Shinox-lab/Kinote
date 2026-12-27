import { useEffect, useState } from 'react';
import { useWorkspace } from '../../lib/queries.js';
import { batchLine, statusLine, type UploadItem } from '../../lib/uploadQueue.js';
import { useUploads, useUploadState } from '../../lib/useUploads.js';
import { DocumentLink } from '../DocumentLink.js';
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, FileIcon, FolderIcon } from '../icons.js';

/** A finished batch leaves by itself after this. */
const LEAVES_AFTER_MS = 6_000;
/** Rows drawn at once; the rest are counted. */
const SHOWN = 100;
const LINK = 'shrink-0 rounded px-1 text-accent-text hover:underline';

function Row({ item }: { item: UploadItem }) {
  const { tenant } = useWorkspace();
  const { retry, remove } = useUploads();
  // Once all of it is sent the server is storing it, and stopping would not undo that.
  const canCancel = item.status === 'waiting' || (item.status === 'uploading' && item.kind === 'file' && item.sent < item.size);
  return (
    <li className="flex items-center gap-2 px-3 py-1.5 text-xs">
      <span className="text-base text-muted">{item.kind === 'folder' ? <FolderIcon /> : <FileIcon />}</span>
      <span className="min-w-0 flex-1">
        {item.documentId ? (
          <DocumentLink tenantSlug={tenant.slug} kind={item.kind === 'folder' ? 'page' : 'file'} id={item.documentId} className="block truncate font-medium text-fg hover:underline">
            {item.name}
          </DocumentLink>
        ) : (
          <span className="block truncate font-medium">{item.name}</span>
        )}
        <span className={`block ${item.status === 'failed' ? 'text-danger' : 'truncate text-muted'}`}>{statusLine(item)}</span>
        {item.status === 'uploading' && item.kind === 'file' && (
          <span className="mt-1 block h-1 overflow-hidden rounded-full bg-active">
            <span className="block h-full bg-accent transition-[width]" style={{ width: `${(item.sent / Math.max(1, item.size)) * 100}%` }} />
          </span>
        )}
      </span>
      {item.status === 'failed' && item.canRetry && (
        <button type="button" className={LINK} onClick={() => retry(item.id)} aria-label={`Try ${item.name} again`}>
          Try again
        </button>
      )}
      {item.status === 'failed' && (
        <button type="button" className={LINK} onClick={() => remove(item.id)} aria-label={`Dismiss ${item.name}`}>
          Dismiss
        </button>
      )}
      {canCancel && (
        <button type="button" className={LINK} onClick={() => remove(item.id)} aria-label={`Cancel ${item.name}`}>
          Cancel
        </button>
      )}
    </li>
  );
}

/** What is being uploaded and what became of it: one line that opens to a row for each file. Not there when there is nothing. */
export function UploadTray() {
  const { uploads, waiting } = useUploadState();
  const { cancelAll, clearFinished, remove } = useUploads();
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState(false);
  const line = batchLine(uploads);
  const failed = uploads.filter((i) => i.status === 'failed');

  // A refusal is no use folded away.
  useEffect(() => {
    if (failed.length > 0) setOpen(true);
  }, [failed.length]);
  useEffect(() => {
    if (uploads.length === 0) setOpen(false);
    if (line.active || held || uploads.length === 0) return;
    const timer = setTimeout(clearFinished, LEAVES_AFTER_MS);
    return () => clearTimeout(timer);
  }, [line.active, held, uploads.length, clearFinished]);

  // The ones that need a look come first.
  const rank = (i: UploadItem) => (i.status === 'failed' ? 0 : i.status === 'uploading' ? 1 : i.status === 'waiting' ? 2 : 3);
  const rows = open ? [...uploads].sort((a, b) => rank(a) - rank(b)) : [];

  return (
    <>
      {/* Said when it starts and when it ends, not at every percent. */}
      <p aria-live="polite" className="sr-only">
        {uploads.length === 0 ? '' : line.active ? `Uploading ${uploads.length === 1 ? uploads[0]!.name : `${uploads.length} files`}` : line.text}
      </p>
      {uploads.length > 0 && (
        <section
          aria-label="Uploads"
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
          className="fixed bottom-4 right-[calc(1rem+var(--panel-room))] z-40 w-[340px] overflow-hidden rounded-xl border border-line bg-surface shadow-pop max-md:inset-x-0 max-md:bottom-0 max-md:w-auto max-md:rounded-b-none"
        >
          <div className="flex items-center gap-1 px-2 py-2">
            <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left text-sm font-medium">
              {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
              <span className="truncate">{waiting && line.active ? 'Waiting to go on…' : line.text}</span>
            </button>
            {line.active ? (
              <button type="button" className={`${LINK} text-xs`} onClick={cancelAll}>
                Cancel all
              </button>
            ) : (
              <button
                type="button"
                aria-label="Close uploads"
                className="rounded p-1 text-muted hover:bg-hover"
                onClick={() => {
                  clearFinished();
                  failed.forEach((i) => remove(i.id));
                }}
              >
                <CloseIcon />
              </button>
            )}
          </div>
          {line.active && (
            <div role="progressbar" aria-label="Uploading" aria-valuenow={line.percent} aria-valuemin={0} aria-valuemax={100} className="h-0.5 bg-active">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${line.percent}%` }} />
            </div>
          )}
          {open && (
            <ul className="max-h-64 overflow-y-auto border-t border-line py-1">
              {rows.slice(0, SHOWN).map((item) => (
                <Row key={item.id} item={item} />
              ))}
              {rows.length > SHOWN && <li className="px-3 py-1.5 text-xs text-muted">and {rows.length - SHOWN} more</li>}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
