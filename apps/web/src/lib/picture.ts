// A picture on a page: its size, and what a paste with one in it means.

/** The sizes in a picture's menu, in percent of the text's width. */
export const PICTURE_SIZES = { Small: 33, Medium: 60, Full: 100 } as const;
/** How much one press of an arrow key changes it. */
export const WIDTH_STEP = 5;
/** What the page can show as a picture. SVG is not among them: it can carry scripts. */
export const PICTURE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';

export type Align = 'left' | 'center' | 'right';

export const clampWidth = (percent: number): number => (Number.isFinite(percent) ? Math.min(100, Math.max(10, Math.round(percent))) : 100);

export const isPictureName = (name: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(name);

/** The width once an edge was dragged `dx` pixels: a centred picture grows at both its edges. */
export function widthAfter(start: { width: number; column: number }, dx: number, edge: 'left' | 'right', align: Align): number {
  const wider = (edge === 'right' ? dx : -dx) * (align === 'center' ? 2 : 1);
  return clampWidth(((start.width + wider) / start.column) * 100);
}

/** The words of an HTML fragment, near enough to know whether there are any. */
const wordsOf = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .trim();

/** Whether these words only name the files they came with, as some file managers write them beside the files. */
function namesOnly(text: string, files: readonly File[]): boolean {
  const names = new Set(files.map((f) => f.name));
  return text.split(/\r?\n/).every((line) => {
    const last = line.trim().split(/[\\/]/).at(-1)!;
    if (last === '' || names.has(last)) return true;
    try {
      return names.has(decodeURIComponent(last));
    } catch {
      return false;
    }
  });
}

/**
 * What to paste when files are on the clipboard. Word and Excel put a picture of the words beside them: the words are
 * meant. A browser's "copy picture" puts HTML without words beside it, and a file manager the names: the files are meant.
 */
export function pastedText(data: Pick<DataTransfer, 'files' | 'getData'>): 'text' | 'files' | 'other' {
  const files = Array.from(data.files);
  if (files.length === 0) return 'other';
  const html = data.getData('text/html');
  if (html) return wordsOf(html) === '' ? 'files' : 'text';
  return namesOnly(data.getData('text/plain'), files) ? 'files' : 'text';
}
