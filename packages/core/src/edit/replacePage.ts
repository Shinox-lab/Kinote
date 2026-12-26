import { randomUUID } from 'node:crypto';
import { createServerEditor, type BlockLike } from '@kinote/shared';
import { markdownBlocks } from '../routing/liveBlocks.js';

const editor = createServerEditor();

/** One piece of a replaced page, in order: a top-level block that stays as it is, or one that is written. */
export type PagePart = { keep: string } | { block: BlockLike };

export interface PageReplacePlan {
  /** What a read of the page gives back once the plan is applied: the new text as Kinote writes it. Empty for no text. */
  markdown: string;
  /** The page already reads like this. */
  unchanged: boolean;
  parts: PagePart[];
}

/** The longest comparison table (current × new pieces); past it only the common start and end are matched. */
const MAX_CELLS = 4_000_000;

/** The whole page as Markdown, nested blocks and list numbers included. Reading it back and writing it again changes nothing. */
export async function pageBlocksMarkdown(blocks: BlockLike[]): Promise<string> {
  return (await editor.blocksToMarkdownLossy(blocks as never)).trim();
}

/** A block without the ids in it, so two blocks that show the same compare equal. */
const bare = (b: BlockLike): unknown => ({ type: b.type, props: b.props ?? {}, content: b.content ?? null, children: (b.children ?? []).map(bare) });
/** Its keys in one order: a version's blocks come back from the database in another than the editor writes. */
const keyOf = (b: BlockLike) =>
  JSON.stringify(bare(b), (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v
  );

/** Markdown as blocks, without the empty paragraph that no text parses to. */
const parsed = async (markdown: string) => (await markdownBlocks(markdown)).filter((b) => !isBlank(b));

const isBlank = (b: BlockLike) => b.type === 'paragraph' && Array.isArray(b.content) && b.content.length === 0 && (b.children ?? []).length === 0;

/** Pairs of equal entries of `a` and `b`, in order: the common start and end, and the longest common run of the rest. */
function matches(a: string[], b: string[]): Array<[number, number]> {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: Array<[number, number]> = Array.from({ length: start }, (_, i) => [i, i]);
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n * m <= MAX_CELLS) {
    const width = m + 1;
    const best = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        best[i * width + j] =
          a[start + i] === b[start + j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (a[start + i] === b[start + j]) out.push([start + i++, start + j++]);
      else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
      else j++;
    }
  }
  for (let i = 0; i < a.length - endA; i++) out.push([endA + i, endB + i]);
  return out;
}

/**
 * How to make a page read as `markdown` while touching as little as possible: top-level blocks whose text is still
 * there stay as they are, with their id, comments and the formatting Markdown cannot carry; the rest is written.
 *
 * A block is compared by what its own Markdown reads back as, which can be several blocks (an image and its caption)
 * or none (a blank line, which stays with the text next to it).
 */
export async function planPageReplace(current: BlockLike[], markdown: string): Promise<PageReplacePlan> {
  const now = await pageBlocksMarkdown(current);
  const same = { markdown: now, unchanged: true, parts: current.map((b) => ({ keep: b.id })) };
  if (now !== '' && markdown.trim() === now) return same;
  const fresh = await parsed(markdown);
  if (fresh.length === 0) return { markdown: '', unchanged: now === '', parts: [] };

  const wanted = fresh.map(keyOf);
  const known = new Set(wanted);
  const pieces: string[] = [];
  /** Where each current block's pieces start, and how many it has. */
  const spans: Array<{ at: number; size: number }> = [];
  for (const block of current) {
    const own = keyOf(block);
    const keys = known.has(own) ? [own] : (await parsed(await pageBlocksMarkdown([block]))).map(keyOf);
    spans.push({ at: pieces.length, size: keys.length });
    pieces.push(...keys);
  }

  const partner = new Map(matches(pieces, wanted));
  /** The new block each kept current block stands for; only blocks all of whose pieces are there, side by side. */
  const stays = new Map<number, number>();
  spans.forEach(({ at, size }, i) => {
    const first = partner.get(at);
    if (size === 0 || first === undefined) return;
    for (let k = 1; k < size; k++) if (partner.get(at + k) !== first + k) return;
    stays.set(i, first);
  });

  /** A blank line stays with the text before or after it. */
  const staysBlank = (i: number): boolean => {
    if (spans[i]!.size > 0) return false;
    let before = i - 1;
    while (before >= 0 && spans[before]!.size === 0) before--;
    let after = i + 1;
    while (after < current.length && spans[after]!.size === 0) after++;
    return stays.has(before) || stays.has(after);
  };

  const parts: PagePart[] = [];
  let i = 0;
  let j = 0;
  /** The current blocks up to `endOld` and the new ones up to `endNew`, which do not match each other. */
  const gap = (endOld: number, endNew: number) => {
    const gone: BlockLike[] = [];
    const late: PagePart[] = [];
    for (; i < endOld; i++) {
      if (staysBlank(i)) (gone.length === 0 ? parts : late).push({ keep: current[i]!.id });
      else gone.push(current[i]!);
    }
    for (; j < endNew; j++) {
      // A changed block keeps the id of the one it takes over from, so links and citations to it still work.
      const at = gone.findIndex((b) => b.type === fresh[j]!.type);
      const id = at === -1 ? randomUUID() : gone.splice(0, at + 1)[at]!.id;
      parts.push({ block: { ...fresh[j]!, id } });
    }
    parts.push(...late);
  };
  for (const [old, at] of stays) {
    gap(old, at);
    parts.push({ keep: current[old]!.id });
    i = old + 1;
    j = at + spans[old]!.size;
  }
  gap(current.length, fresh.length);

  if (parts.length === current.length && parts.every((x) => 'keep' in x)) return same;

  // The text decides: if keeping blocks would make the page read differently (a list's numbers, say), write it all.
  // "Differently" is what it reads back as, not its characters: an address someone typed is not written like a link,
  // but reads back as the same one.
  const byId = new Map(current.map((b) => [b.id, b]));
  const result = await pageBlocksMarkdown(parts.map((x) => ('keep' in x ? byId.get(x.keep)! : x.block)));
  const target = await pageBlocksMarkdown(fresh);
  if (result !== target) {
    const back = (await parsed(result)).map(keyOf);
    if (back.length !== wanted.length || back.some((key, n) => key !== wanted[n])) return { markdown: target, unchanged: false, parts: fresh.map((block) => ({ block })) };
  }
  return { markdown: result, unchanged: false, parts };
}

type Inline = { type?: string; text?: string; styles?: object; href?: string; content?: Inline[] };
/** Inline content with a link that only shows its own address as that text: reading Markdown makes those by itself. */
function plainAddresses(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  const out: Inline[] = [];
  for (const node of content as Inline[]) {
    const shown = node.type === 'link' ? (node.content ?? []).map((c) => c.text ?? '').join('') : '';
    const bare = shown !== '' && [shown, `mailto:${shown}`, `http://${shown}`].includes(node.href ?? '');
    for (const leaf of bare ? node.content! : [node]) {
      const last = out.at(-1);
      if (last?.type === 'text' && leaf.type === 'text' && JSON.stringify(last.styles) === JSON.stringify(leaf.styles)) out[out.length - 1] = { ...last, text: `${last.text}${leaf.text}` };
      else out.push(leaf);
    }
  }
  return out;
}
const withPlainAddresses = (b: BlockLike): BlockLike => ({ ...b, content: plainAddresses(b.content), children: (b.children ?? []).map(withPlainAddresses) }) as BlockLike;

/** Whether the page has something its Markdown does not carry: colours, underline, alignment, indents, captions, drawings. */
export async function formattingLost(blocks: BlockLike[]): Promise<boolean> {
  const back = await parsed(await pageBlocksMarkdown(blocks));
  const shown = blocks.filter((b) => !isBlank(b));
  return shown.length !== back.length || shown.some((b, i) => keyOf(withPlainAddresses(b)) !== keyOf(withPlainAddresses(back[i]!)));
}
