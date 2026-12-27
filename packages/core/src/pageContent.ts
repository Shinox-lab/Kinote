import * as Y from 'yjs';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { pages, type DbTransaction } from '@kinote/db';
import { DRAWINGS_MAP, FIELDS_MAP } from '@kinote/contracts';

const BLOCKS = 'document-store';
/** Elements that hold text or blocks and say nothing by themselves. */
const FRAMES = new Set(['blockGroup', 'blockContainer', 'paragraph', 'hardBreak']);

function* nodesOf(parent: Y.XmlFragment): Generator<Y.XmlElement | Y.XmlText> {
  for (const node of parent.toArray()) {
    if (node instanceof Y.XmlText) yield node;
    else if (node instanceof Y.XmlElement) {
      yield node;
      yield* nodesOf(node);
    }
  }
}

function textOf(node: Y.XmlText): string {
  return (node.toDelta() as { insert?: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('');
}

/**
 * Whether anything is written or shown on a page: words, a file, a drawing, a field value. A page without is a plain
 * folder. Its title does not count. Read off the live document's nodes, which costs far less than its blocks.
 */
export function pageHasText(ydoc: Y.Doc): boolean {
  if (ydoc.getMap(FIELDS_MAP).size > 0) return true;
  for (const node of nodesOf(ydoc.getXmlFragment(BLOCKS))) {
    if (node instanceof Y.XmlText ? textOf(node).trim() !== '' : !FRAMES.has(node.nodeName)) return true;
  }
  return false;
}

/** The files shown in a page's text, once each. */
export function embeddedFileIds(ydoc: Y.Doc): string[] {
  const ids = new Set<string>();
  for (const node of nodesOf(ydoc.getXmlFragment(BLOCKS))) {
    if (!(node instanceof Y.XmlElement) || node.nodeName !== 'fileEmbed') continue;
    const id = node.getAttribute('documentId');
    if (id) ids.add(id);
  }
  return [...ids];
}

/** An empty paragraph in a block of its own, such as an editor keeps at the end of a page. */
function isEmptyLine(node: Y.XmlElement | Y.XmlText | Y.XmlHook): boolean {
  if (!(node instanceof Y.XmlElement) || node.nodeName !== 'blockContainer' || node.length !== 1) return false;
  const line = node.get(0);
  return line instanceof Y.XmlElement && line.nodeName === 'paragraph' && line.toArray().every((t) => t instanceof Y.XmlText && t.length === 0);
}

function said(node: Y.XmlFragment | Y.XmlText): unknown {
  if (node instanceof Y.XmlText) {
    const out: { insert: unknown; marks: string }[] = [];
    for (const { insert, attributes } of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
      // A comment is talk about the page, not part of it.
      const marks = JSON.stringify(Object.entries(attributes ?? {}).filter(([name]) => !name.startsWith('comment')).sort(([a], [b]) => (a < b ? -1 : 1)));
      const last = out.at(-1);
      if (last && last.marks === marks && typeof last.insert === 'string' && typeof insert === 'string') last.insert += insert;
      else out.push({ insert, marks });
    }
    return out;
  }
  const inside = node.toArray();
  if (node instanceof Y.XmlElement) return [node.nodeName, Object.entries(node.getAttributes()).sort(([a], [b]) => (a < b ? -1 : 1)), inside.map((n) => said(n as Y.XmlElement | Y.XmlText))];
  return inside.map((n) => said(n as Y.XmlElement | Y.XmlText));
}

/**
 * Whether two states of a page say the same: its title, words, blocks, field values and drawings. Comment marks and empty
 * lines at the end don't count: an editor adds one as soon as someone clicks in the text.
 */
export function samePageContent(a: Y.Doc, b: Y.Doc): boolean {
  const key = (doc: Y.Doc) => {
    const top = doc.getXmlFragment(BLOCKS).toArray().flatMap((n) => (n instanceof Y.XmlElement && n.nodeName === 'blockGroup' ? n.toArray() : [n]));
    while (top.length > 0 && isEmptyLine(top.at(-1)!)) top.pop();
    return JSON.stringify([top.map((n) => said(n as Y.XmlElement | Y.XmlText)), ...['meta', FIELDS_MAP, DRAWINGS_MAP].map((name) => sorted(doc.getMap(name).toJSON()))]);
  };
  return key(a) === key(b);
}

/** The same value with every object's keys in order: two copies of a document may list them differently. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]));
}

/** A stored live document, opened. */
export function openYDoc(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(state));
  return doc;
}

/** Pages looked at in one go by `settleHasText`: what is left is settled by the next reader. */
const SETTLE_AT_ONCE = 200;

/** Works out `pages.has_text` for the pages saved before it was kept, and stores it. Answers what it found. */
export async function settleHasText(tx: DbTransaction, tenantId: string, pageIds: string[]): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>();
  if (pageIds.length === 0) return found;
  const rows = await tx
    .select({ id: pages.documentId, ydocState: pages.ydocState })
    .from(pages)
    .where(and(eq(pages.tenantId, tenantId), inArray(pages.documentId, pageIds.slice(0, SETTLE_AT_ONCE)), isNull(pages.hasText)));
  for (const row of rows) found.set(row.id, pageHasText(openYDoc(row.ydocState)));
  for (const value of [true, false]) {
    const ids = [...found].filter(([, has]) => has === value).map(([id]) => id);
    if (ids.length === 0) continue;
    // Only where still unknown: an edit stored meanwhile has said it better.
    await tx
      .update(pages)
      .set({ hasText: value })
      .where(and(eq(pages.tenantId, tenantId), inArray(pages.documentId, ids), isNull(pages.hasText)));
  }
  return found;
}
