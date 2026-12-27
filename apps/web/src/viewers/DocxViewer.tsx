import { VIEWER_TIMEOUT_MS, withTimeout } from '../lib/viewers.js';
import { Loading } from '../components/ui.js';
import { Html } from './Html.js';
import { PROSE } from './prose.js';
import { docxToHtml } from './docx.js';
import { useObjectUrls } from '../lib/useObjectUrls.js';
import { useAsyncOrThrow } from './useAsyncOrThrow.js';

/** Word's text, structure and pictures, cleaned (see sanitize.ts). A file Word's reader refuses falls back to the download. */
export default function DocxViewer({ bytes, versionId }: { bytes: ArrayBuffer; versionId: string }) {
  const read = useAsyncOrThrow(versionId, () => withTimeout(docxToHtml(bytes), VIEWER_TIMEOUT_MS));
  const pictures = useObjectUrls(read?.pictures);
  if (read === undefined) return <Loading what="document" />;
  return <Html html={read.html} className={PROSE} pictures={pictures} />;
}
