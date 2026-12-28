import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { fileBytesQuery } from '../lib/useFileBytes.js';
import { useContents, useFile, useWorkspace } from '../lib/queries.js';
import { useObjectUrls, type PictureFile } from '../lib/useObjectUrls.js';
import { findPictures, picturesIn } from './markdownPictures.js';
import type { MarkdownPictures } from './sanitize.js';

const SHOWN = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const NOTHING: ReturnType<typeof findPictures> = new Map();

/** The pictures a Markdown file names, from the folder it is in. They come all at once, so the text moves only one time. */
export function useMarkdownPictures(source: string, fileId: string | undefined): MarkdownPictures {
  const { tenant } = useWorkspace();
  const hrefs = useMemo(() => (fileId ? picturesIn(source) : []), [source, fileId]);
  const { data: file } = useFile(hrefs.length > 0 ? fileId : undefined);
  const { data: folder } = useContents(file?.spaceId, file?.parentId ?? null, { enabled: hrefs.length > 0 });
  const found = useMemo(() => (folder ? findPictures(hrefs, folder.items) : NOTHING), [hrefs, folder]);
  const wanted = [...found].flatMap(([href, f]) => (f && f !== 'unshown' ? [{ href, versionId: f.versionId! }] : []));
  const read = useQueries({ queries: [...new Set(wanted.map((w) => w.versionId))].map((id) => fileBytesQuery(tenant.id, id)) });
  const done = read.every((r) => !r.isPending);
  const files = useMemo(() => {
    const byVersion = new Map([...new Set(wanted.map((w) => w.versionId))].map((id, i) => [id, read[i]!.data]));
    const out = new Map<string, PictureFile>();
    if (done) for (const { href, versionId } of wanted) {
      const data = byVersion.get(versionId);
      if (data && SHOWN.includes(data.mimeType)) out.set(href, { bytes: data.bytes, type: data.mimeType });
    }
    return out;
    // `wanted` and `read` say nothing `found` and `done` don't: a version's bytes never change.
  }, [found, done]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useObjectUrls(files);
  return useMemo(
    () => ({
      shown,
      missing: new Set([...found].flatMap(([href, f]) => (f === null ? [href] : []))),
      unshown: new Set([...found].flatMap(([href, f]) => (f === 'unshown' || (f && done && !files.has(href)) ? [href] : []))),
    }),
    [shown, found, files, done]
  );
}
