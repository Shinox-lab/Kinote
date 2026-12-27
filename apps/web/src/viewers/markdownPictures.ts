import { Marked } from 'marked';
import type { ContentsItem } from '@kinote/contracts';
import { MOST_PICTURES, MOST_PICTURE_BYTES } from '../lib/viewers.js';

// A Markdown file names its pictures by where they lie beside it. Here they are looked for in the file's own folder, by
// name alone: folders inside it (`images/`) are not kept as such by everyone who uploads. One from the web is never asked for.

export type FolderFile = Pick<ContentsItem, 'kind' | 'title' | 'versionId' | 'sizeBytes'>;

/** The file a picture's address means, without the folders before it; null for one from the web or written into the text. */
export function pictureName(href: string): string | null {
  const path = href.replace(/\\/g, '/');
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) return null;
  const last = path.replace(/[?#].*$/s, '').split('/').at(-1)!;
  try {
    return decodeURIComponent(last) || null;
  } catch {
    // A plain % in a name.
    return last;
  }
}

const marked = new Marked({ async: false, gfm: true });

/** The addresses of the pictures in a text that may be files of its folder, each once. */
export function picturesIn(source: string): string[] {
  const found = new Set<string>();
  marked.walkTokens(marked.lexer(source), (token) => {
    if (token.type === 'image' && pictureName(token.href) !== null) found.add(token.href);
  });
  return [...found];
}

/** For each address the folder's file; null: there is none; 'unshown': there is, but it is no picture we show, or one too many. */
export function findPictures<T extends FolderFile>(hrefs: readonly string[], items: readonly T[]): Map<string, T | 'unshown' | null> {
  const files = items.filter((i) => i.kind === 'file');
  const plain = (s: string) => s.normalize('NFC').toLowerCase();
  let count = 0;
  let total = 0;
  return new Map(
    hrefs.map((href): [string, T | 'unshown' | null] => {
      const name = pictureName(href)!;
      const file = files.find((f) => f.title === name) ?? files.find((f) => plain(f.title) === plain(name));
      if (!file) return [href, null];
      const size = file.sizeBytes ?? 0;
      if (!file.versionId || !/\.(png|jpe?g|gif|webp)$/i.test(file.title) || count === MOST_PICTURES || total + size > MOST_PICTURE_BYTES) return [href, 'unshown'];
      count += 1;
      total += size;
      return [href, file];
    })
  );
}
