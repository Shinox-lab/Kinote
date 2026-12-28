import { stringify as stringifyYaml } from 'yaml';
import { createServerEditor, type BlockLike } from '@kinote/shared';
import { fieldValueFits, type FieldDef } from '@kinote/contracts';
import { relativeLink } from './paths.js';

const editor = createServerEditor();
const WIKI_LINK = /\[\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\]/gi;

/** What a page's Markdown needs to know about the rest of the export. */
export interface LinkContext {
  /** The page's own path in the zip. */
  fromPath: string;
  /** A document's path in the zip, or undefined when it is not exported. */
  pathOf(documentId: string): string | undefined;
  /** An exported document's title (for old `[[id]]` links, which carry none). */
  titleOf(documentId: string): string | undefined;
  /** An exported file's mime type. */
  mimeOf(documentId: string): string | undefined;
  userName(userId: string): string | undefined;
  groupName(groupId: string): string | undefined;
  /** Where a drawing of this page is written, as `.svg` or `.excalidraw`. */
  drawingPath(drawingId: string, ext: 'svg' | 'excalidraw'): string;
  /** Whether the drawing's SVG could be drawn. */
  hasSvg(drawingId: string): boolean;
}

export interface UnresolvedLink {
  targetId: string;
  text: string;
}

type Inline = Record<string, unknown>;
const text = (t: string): Inline => ({ type: 'text', text: t, styles: {} });
const link = (href: string, label: string): Inline => ({ type: 'link', href, content: [text(label)] });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A page's blocks as standard Markdown (the body, without front matter). Kinote's
 * own nodes are first turned into plain BlockNote ones: page links into
 * relative links (plain text when the target is not exported, reported in
 * `unresolved`), mentions into `@Name`, file embeds into images or links,
 * collection views into a link, drawings into their SVG and a link to the
 * `.excalidraw` file, callouts into `> [!note]` quotes.
 */
export async function pageToMarkdown(
  blocks: BlockLike[],
  ctx: LinkContext
): Promise<{ body: string; unresolved: UnresolvedLink[] }> {
  const unresolved: UnresolvedLink[] = [];
  const rel = (id: string) => {
    const target = ctx.pathOf(id.toLowerCase());
    return target === undefined ? undefined : relativeLink(ctx.fromPath, target);
  };
  const linkOrText = (id: string, label: string): Inline => {
    const href = rel(id);
    if (href !== undefined) return link(href, label);
    unresolved.push({ targetId: id.toLowerCase(), text: label });
    return text(label);
  };

  const inlines = (items: unknown[]): unknown[] =>
    items.flatMap((item): unknown[] => {
      if (!isRecord(item)) return [item];
      const props = isRecord(item.props) ? item.props : {};
      switch (item.type) {
        case 'pageLink':
          return [linkOrText(str(props.documentId), str(props.title) || 'Untitled')];
        case 'mention':
          return [text(`@${ctx.userName(str(props.userId).toLowerCase()) ?? str(props.name)}`)];
        case 'groupMention':
          return [text(`@${ctx.groupName(str(props.groupId).toLowerCase()) ?? str(props.name)}`)];
        case 'text':
          return wikiLinks(item);
        default:
          return [item];
      }
    });

  /** Splits a text node around its old `[[id]]` links. */
  const wikiLinks = (node: Inline): unknown[] => {
    const value = str(node.text);
    const out: unknown[] = [];
    let last = 0;
    for (const match of value.matchAll(WIKI_LINK)) {
      const id = match[1]!.toLowerCase();
      if (ctx.pathOf(id) === undefined) {
        unresolved.push({ targetId: id, text: match[0] });
        continue;
      }
      if (match.index! > last) out.push({ ...node, text: value.slice(last, match.index) });
      out.push(linkOrText(id, ctx.titleOf(id) ?? 'Untitled'));
      last = match.index! + match[0].length;
    }
    if (last === 0) return [node];
    if (last < value.length) out.push({ ...node, text: value.slice(last) });
    return out;
  };

  const content = (c: unknown): unknown => {
    if (Array.isArray(c)) return inlines(c);
    if (!isRecord(c) || c.type !== 'tableContent' || !Array.isArray(c.rows)) return c;
    return {
      ...c,
      rows: c.rows.map((row) =>
        isRecord(row) && Array.isArray(row.cells)
          ? {
              ...row,
              cells: row.cells.map((cell) =>
                Array.isArray(cell) ? inlines(cell) : isRecord(cell) && Array.isArray(cell.content) ? { ...cell, content: inlines(cell.content) } : cell
              ),
            }
          : row
      ),
    };
  };

  const paragraph = (id: string, inline: unknown[]): BlockLike => ({ id, type: 'paragraph', props: {}, content: inline, children: [] });

  const convert = (list: BlockLike[]): BlockLike[] =>
    list.flatMap((b): BlockLike[] => {
      const props = b.props ?? {};
      const children = convert(b.children ?? []);
      switch (b.type) {
        case 'fileEmbed': {
          const id = str(props.documentId).toLowerCase();
          const name = str(props.caption) || str(props.name) || 'File';
          const href = rel(id);
          if (href !== undefined && ctx.mimeOf(id)?.startsWith('image/')) {
            return [{ id: b.id, type: 'image', props: { url: href, name, caption: '' }, children }];
          }
          return [{ ...paragraph(b.id, [linkOrText(id, name)]), children }];
        }
        case 'collectionView':
          return [{ ...paragraph(b.id, [linkOrText(str(props.collectionId), str(props.title) || 'Collection')]), children }];
        case 'drawing': {
          const drawingId = str(props.drawingId);
          const title = str(props.title) || 'Drawing';
          const out: BlockLike[] = [];
          if (ctx.hasSvg(drawingId)) {
            out.push({ id: `${b.id}-svg`, type: 'image', props: { url: relativeLink(ctx.fromPath, ctx.drawingPath(drawingId, 'svg')), name: title, caption: '' }, children: [] });
          }
          out.push({ ...paragraph(b.id, [link(relativeLink(ctx.fromPath, ctx.drawingPath(drawingId, 'excalidraw')), `${title} (Excalidraw)`)]), children });
          return out;
        }
        case 'callout': {
          const emoji = str(props.emoji);
          const inline = Array.isArray(b.content) ? inlines(b.content) : [];
          return [{ id: b.id, type: 'quote', props: {}, content: [text(`[!note] ${emoji ? `${emoji} ` : ''}`), ...inline], children }];
        }
        default:
          return [{ ...b, content: content(b.content), children }];
      }
    });

  const body = (await editor.blocksToMarkdownLossy(convert(blocks) as never)).trim();
  return { body: body ? `${body}\n` : '', unresolved };
}

/** YAML front matter between `---` lines, keys in the order given. */
export function frontMatter(fields: Record<string, unknown>): string {
  return `---\n${stringifyYaml(fields, { lineWidth: 0 })}---\n`;
}

/**
 * A collection field's raw value as it goes in a row page's front matter:
 * choice labels for selects, names for people, relative links for pages
 * (the title when the page is not exported), `YYYY-MM-DD` dates (a range as
 * `start/end`). Undefined for an ill-typed or empty value: the key is left out.
 */
export function fieldValueForExport(
  field: FieldDef,
  raw: unknown,
  names: { user(id: string): string | undefined; pagePath(id: string): string | undefined; pageTitle(id: string): string | undefined },
  fromPath: string
): unknown {
  if (!fieldValueFits(field, raw)) return undefined;
  const choice = (id: string) => field.options.choices?.find((c) => c.id === id)?.name;
  const kept = (list: Array<string | undefined>) => list.filter((s): s is string => !!s);
  switch (field.type) {
    case 'text':
    case 'number':
    case 'checkbox':
      return raw;
    case 'date': {
      const { start, end } = raw as { start: string; end?: string };
      return end && end !== start ? `${start}/${end}` : start;
    }
    case 'select':
      return choice(raw as string);
    case 'multi_select':
      return kept((raw as string[]).map(choice));
    case 'person':
      return kept((raw as string[]).map((id) => names.user(id)));
    case 'page':
      return kept(
        (raw as string[]).map((id) => {
          const title = names.pageTitle(id);
          const target = names.pagePath(id);
          return target === undefined ? title : `[${title ?? 'Untitled'}](${relativeLink(fromPath, target)})`;
        })
      );
  }
}
