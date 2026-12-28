import { useId, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../lib/api.js';
import { CAPTURE_MAX, SHAPE_OPTIONS, captureBatch, takeCaptureFiles } from '../../lib/capture.js';
import { namePasted, readDrop } from '../../lib/pickFolder.js';
import { pastedText } from '../../lib/picture.js';
import { realSpaces } from '../../lib/places.js';
import { usePage, useRefresh, useSpaces } from '../../lib/queries.js';
import { useDropSpot } from '../drive/DropLayer.js';
import { Button, ErrorNote } from '../ui.js';

/** Where a capture may be limited to: `''` anywhere, `space:<id>` or `page:<id>`. */
function scopeBody(limit: string): { scope_space_id?: string; scope_page_id?: string } {
  if (limit.startsWith('space:')) return { scope_space_id: limit.slice(6) };
  if (limit.startsWith('page:')) return { scope_page_id: limit.slice(5) };
  return {};
}

/**
 * The box at the top of the Capture page: any text up to 20,000 characters,
 * files to go with it (or alone), where to limit it to, and Send. Files are
 * chosen, dropped or pasted: the text goes with the first, each other one is a
 * capture of its own. Opening Capture from a space or page presets the limit
 * to it. A file is uploaded to the sender's Inbox first; its text is routed
 * once it has been read.
 */
export function CaptureBox({ preset }: { preset: { space?: string; page?: string } }) {
  const id = useId();
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(preset.page ? `page:${preset.page}` : preset.space ? `space:${preset.space}` : '');
  const [shape, setShape] = useState<(typeof SHAPE_OPTIONS)[number]['value']>('auto');
  const [files, setFiles] = useState<File[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const take = (more: readonly File[], unread: readonly string[] = []) => {
    const next = takeCaptureFiles(files, more);
    setFiles(next.files);
    setProblems([...next.problems, ...unread.map((name) => `${name}: the browser could not read it.`)]);
  };
  const dropSpot = useDropSpot('own', 'Capture');
  // Uploaded, but not yet captured: sent again after an error, it is not uploaded twice.
  const uploaded = useRef(new Map<File, string>());
  const { data: spaces } = useSpaces();
  const { data: page } = usePage(preset.page);
  const refresh = useRefresh();
  // A second click can land before the button re-renders as disabled: one send per text.
  const sending = useRef(false);
  const send = useMutation({
    mutationFn: async () => {
      const inbox = (spaces ?? []).find((s) => s.kind === 'inbox');
      for (const one of captureBatch(text, files)) {
        const { file } = one;
        if (file && !uploaded.current.has(file)) {
          const form = new FormData();
          form.append('space_id', inbox?.id ?? '');
          form.append('file', file, file.name);
          uploaded.current.set(file, (await api.uploadFile(form)).document.id);
        }
        const fileId = file && uploaded.current.get(file);
        await api.createCapture({ text: one.text, shape, ...(fileId ? { file_id: fileId } : {}), ...scopeBody(limit) });
        // Each leaves the box as it goes: after an error, what is left is what was not sent.
        if (file) {
          uploaded.current.delete(file);
          setFiles((now) => now.filter((f) => f !== file));
        }
        if (one.text) setText((now) => (now === one.text ? '' : now));
      }
    },
    onSuccess: () => setProblems([]),
    onSettled: () => {
      sending.current = false;
      void refresh('tree');
      void refresh('captures');
    },
  });

  const length = text.length;
  const over = length > CAPTURE_MAX;
  const writable = realSpaces(spaces).filter((s) => s.myRole !== 'viewer' && !s.archivedAt);

  return (
    <form
      {...dropSpot}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        void readDrop(event.dataTransfer).then((picked) => take(picked.files.map((f) => f.file), picked.unread));
      }}
      onPaste={(event) => {
        if (pastedText(event.clipboardData) !== 'files') return;
        event.preventDefault();
        take(namePasted(Array.from(event.clipboardData.files), new Date()));
      }}
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (sending.current || over || (text.trim() === '' && files.length === 0)) return;
        sending.current = true;
        send.mutate();
      }}
    >
      <label htmlFor={`${id}-text`} className="text-sm font-medium text-fg">
        What do you want to file?
      </label>
      <textarea
        id={`${id}-text`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={5}
        placeholder="Paste notes, a decision, a change… the routing engine files each fact on the right page."
        className="w-full resize-y rounded-md border border-line bg-page px-3 py-2 text-sm text-fg"
      />
      <div className="flex flex-wrap items-center gap-2">
        <input
          id={`${id}-file`}
          type="file"
          multiple
          className="sr-only"
          accept=".pdf,.docx,.pptx,.xlsx,.csv,.txt,.md,.json,.yaml,.yml,.html,.htm,.log,.js,.ts,.tsx,.jsx,.py,.go,.rs,.java,.sh,.sql,.css,.toml,.png,.jpg,.jpeg,.webp,.gif,.mp3,.wav,.m4a,.ogg,.flac,.aac,.mp4,.mov,.webm,.mkv,.m4v,.avi"
          onChange={(event) => {
            take(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
        <label
          htmlFor={`${id}-file`}
          className="inline-flex cursor-pointer items-center rounded-md border border-line bg-page px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-hover max-md:min-h-11"
        >
          Attach files
        </label>
        <span className="text-xs text-muted">or drop or paste them here</span>
      </div>
      {files.length > 0 && (
        <ul aria-label="Files to capture" className="flex flex-wrap gap-2">
          {files.map((file, i) => (
            <li key={`${i} ${file.name}`} className="flex min-w-0 items-center gap-1.5 rounded-full bg-hover px-2.5 py-1 text-xs text-fg max-md:py-0">
              <span className="min-w-0 truncate">{file.name}</span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                disabled={send.isPending}
                onClick={() => setFiles(files.filter((f) => f !== file))}
                className="text-muted hover:text-fg max-md:min-h-11 max-md:min-w-8"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length > 1 && <p className="text-xs text-muted">Your text goes with the first file. Each other file is a capture of its own.</p>}
      {problems.length > 0 && (
        <ul role="alert" className="text-xs text-danger">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <label className="flex min-w-0 items-center gap-2 text-xs text-muted">
            <span>File as</span>
            <select
              aria-label="File as"
              value={shape}
              onChange={(event) => setShape(event.target.value as typeof shape)}
              className="rounded-md border border-line bg-page px-2 py-1.5 text-xs text-fg"
            >
              {SHAPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center gap-2 text-xs text-muted">
            <span>Limit to</span>
            <select
              aria-label="Limit to"
              value={limit}
              onChange={(event) => setLimit(event.target.value)}
              className="min-w-0 max-w-[16rem] rounded-md border border-line bg-page px-2 py-1.5 text-xs text-fg"
            >
              <option value="">Anywhere</option>
              {preset.page && <option value={`page:${preset.page}`}>This page: {page?.title ?? '…'}</option>}
              {writable.map((s) => (
                <option key={s.id} value={`space:${s.id}`}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-xs tabular-nums ${over ? 'font-semibold text-danger' : 'text-muted'}`}>
            {length.toLocaleString('en-US')} / {CAPTURE_MAX.toLocaleString('en-US')}
          </span>
          <Button type="submit" disabled={over || (text.trim() === '' && files.length === 0) || send.isPending}>
            {send.isPending && files.length > 0 ? 'Uploading…' : 'Send'}
          </Button>
        </div>
      </div>
      <ErrorNote error={send.error} />
    </form>
  );
}
