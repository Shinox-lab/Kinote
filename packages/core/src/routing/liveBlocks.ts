import * as Y from 'yjs';
import { createServerEditor } from '@kinote/shared';
import { and, eq } from 'drizzle-orm';
import { pages, type DbTransaction } from '@kinote/db';
import { flattenBlocks, restorePageLinks, stripRemoteMedia, type BlockLike } from '@kinote/shared';
import { FIELDS_MAP } from '@kinote/contracts';

const editor = createServerEditor();

/**
 * The page's live title, top-level blocks and raw field values (the `fields`
 * map, unchecked), read from the stored Yjs state (what collab last stored).
 * Null when the page has no live document.
 */
export async function readLiveBlocks(
  tx: DbTransaction,
  tenantId: string,
  pageId: string
): Promise<{ title: string; blocks: BlockLike[]; fields: Record<string, unknown> } | null> {
  const [row] = await tx
    .select({ ydocState: pages.ydocState })
    .from(pages)
    .where(and(eq(pages.tenantId, tenantId), eq(pages.documentId, pageId)));
  if (!row) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, row.ydocState);
  const title = doc.getMap('meta').get('title');
  return {
    title: typeof title === 'string' ? title : '',
    blocks: editor.yDocToBlocks(doc, 'document-store') as BlockLike[],
    fields: doc.getMap(FIELDS_MAP).toJSON(),
  };
}

/** A top-level block's own plain text (its children are left out). */
export function blockText(block: BlockLike): string {
  return flattenBlocks([{ ...block, children: [] }])[0]?.text ?? '';
}

/**
 * A block's own content as Markdown, its nested children left out: what
 * receipts show before and after, and what Undo compares. Engine replaces
 * keep a block's children, so they are never part of a change.
 */
export async function blockMarkdown(block: BlockLike): Promise<string> {
  return (await editor.blocksToMarkdownLossy([{ ...block, children: [] } as any])).trim();
}

/**
 * Each top-level block as Markdown, whole: with what is nested in it, and a numbered item with the number the page
 * shows. For reading; what is compared or written goes through `blockMarkdown`.
 */
export async function blockUnits(blocks: BlockLike[]): Promise<string[]> {
  let number = 0;
  const numbered = blocks.map((b) => {
    if (b.type !== 'numberedListItem') {
      number = 0;
      return b;
    }
    number = number > 0 ? number + 1 : Number(b.props?.start ?? 1) || 1;
    return { ...b, props: { ...b.props, start: number } };
  });
  return Promise.all(numbered.map(async (b) => (await editor.blocksToMarkdownLossy([b as any])).trim()));
}

/**
 * BlockNote blocks for engine-written Markdown. Images and other media that
 * point at another site become plain links (stripRemoteMedia): a model told by
 * planted text to add one must not make every reader's browser fetch it.
 */
export async function markdownBlocks(markdown: string): Promise<BlockLike[]> {
  return stripRemoteMedia(restorePageLinks((await editor.tryParseMarkdownToBlocks(markdown)) as BlockLike[]));
}

/** A new page's stored Yjs state: `blocks` under `title`, with `fields` as its field values. */
export function encodeBlocksYDoc(title: string, blocks: BlockLike[], fields: Record<string, unknown> = {}): Buffer {
  const doc = editor.blocksToYDoc(blocks as any, 'document-store');
  doc.getMap('meta').set('title', title);
  const map = doc.getMap(FIELDS_MAP);
  for (const [fieldId, value] of Object.entries(fields)) map.set(fieldId, value);
  return Buffer.from(Y.encodeStateAsUpdate(doc));
}
