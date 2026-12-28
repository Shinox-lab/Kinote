import { useMemo } from 'react';
import { TEXT_PREVIEW_CHARS, capText } from '../lib/viewers.js';
import { Html } from './Html.js';
import { PROSE } from './prose.js';
import { markdownToHtml } from './sanitize.js';
import { useMarkdownPictures } from './useMarkdownPictures.js';

/** A Markdown file as a document: parsed, raw HTML turned into text, then cleaned (see sanitize.ts). `fileId`: the file
 * itself, so pictures it names can be found beside it. */
export default function MarkdownViewer({ bytes, fileId }: { bytes: ArrayBuffer; fileId?: string }) {
  const { text, truncated } = useMemo(() => capText(new TextDecoder('utf-8').decode(bytes), TEXT_PREVIEW_CHARS), [bytes]);
  const pictures = useMarkdownPictures(text, fileId);
  const html = useMemo(() => markdownToHtml(text, fileId ? pictures : undefined), [text, fileId, pictures]);
  return (
    <div className="flex flex-col gap-2">
      <div className="mx-auto w-full max-w-[660px]"><Html html={html} className={PROSE} pictures={pictures.shown} /></div>
      {truncated && <p className="text-xs text-muted">Showing the first {TEXT_PREVIEW_CHARS.toLocaleString('en-US')} characters. Download the file to read the rest.</p>}
    </div>
  );
}
