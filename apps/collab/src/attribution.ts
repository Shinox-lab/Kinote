import * as Y from 'yjs';
import { BLOCK_FRAGMENT } from './fragment.js';

/**
 * Which BlockNote blocks a Yjs transaction changed, and whether it changed the
 * page at all.
 *
 * A page's fragment is BlockNote's ProseMirror tree mirrored in Yjs:
 *
 *   XmlFragment(BLOCK_FRAGMENT)
 *     blockGroup
 *       blockContainer {id}
 *         <content element named by the block type, e.g. paragraph> > XmlText
 *         blockGroup?            (nested children, same shape again)
 *
 * The title lives in the `meta` map, outside the fragment; collection field
 * values in the `fields` map, keyed by field id; drawing scenes in the
 * `drawings` map, keyed by drawing id (each a map of elements).
 */

const BLOCK_CONTAINER = 'blockContainer';
const META = 'meta';
/** The page's field values (FIELDS_MAP): a change to a key is named `field:<key>`. */
const FIELDS = 'fields';
/** Drawing scenes (DRAWINGS_MAP): a change names the drawing block showing that scene. */
const DRAWINGS = 'drawings';
const DRAWING_NODE = 'drawing';

type AnyType = Y.AbstractType<any>;

function parentOf(type: AnyType): AnyType | null {
  const parent = type._item?.parent;
  return parent instanceof Y.AbstractType ? parent : null;
}

/** True when the type, or any type it sits in, has been deleted. */
function isDeleted(type: AnyType): boolean {
  for (let t: AnyType | null = type; t; t = parentOf(t)) {
    if (t._item?.deleted) return true;
  }
  return false;
}

/** The nearest `blockContainer` at or above `type`, or null (root, meta, ...). */
function nearestContainer(type: AnyType): Y.XmlElement | null {
  for (let t: AnyType | null = type; t; t = parentOf(t)) {
    if (t instanceof Y.XmlElement && t.nodeName === BLOCK_CONTAINER) return t;
  }
  return null;
}

function rootOf(type: AnyType): AnyType {
  let t = type;
  for (let p = parentOf(t); p; p = parentOf(t)) t = p;
  return t;
}

/** Adds the id of every live `blockContainer` in `type`'s subtree (itself included). */
function collectContainers(type: AnyType, ids: Set<string>): void {
  if (type instanceof Y.XmlElement && type.nodeName === BLOCK_CONTAINER) {
    const id = type.getAttribute('id');
    if (typeof id === 'string' && id !== '') ids.add(id);
  }
  if (type instanceof Y.XmlElement || type instanceof Y.XmlFragment) {
    for (const child of type.toArray()) {
      if (child instanceof Y.XmlElement) collectContainers(child, ids);
    }
  }
}

/** drawingId → the id of the first live block showing it, read from the fragment. */
function drawingBlocks(doc: Y.Doc): Map<string, string> {
  const out = new Map<string, string>();
  const fragment = doc.share.get(BLOCK_FRAGMENT);
  const walk = (type: AnyType) => {
    if (!(type instanceof Y.XmlElement || type instanceof Y.XmlFragment)) return;
    for (const child of type.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === DRAWING_NODE) {
        const drawingId = child.getAttribute('drawingId');
        const container = nearestContainer(child);
        const id = container?.getAttribute('id');
        if (typeof drawingId === 'string' && drawingId !== '' && typeof id === 'string' && !out.has(drawingId)) out.set(drawingId, id);
      }
      walk(child);
    }
  };
  if (fragment) walk(fragment);
  return out;
}

/** The drawing ids a transaction changed scenes of: keys of the `drawings` map, or the key an element map sits under. */
function changedDrawingIds(tx: Y.Transaction, drawings: AnyType): Set<string> {
  const ids = new Set<string>();
  for (const [type, keys] of tx.changed) {
    if (type === drawings) {
      for (const key of keys) if (typeof key === 'string' && key !== '') ids.add(key);
    } else if (parentOf(type) === drawings && typeof type._item?.parentSub === 'string') {
      ids.add(type._item.parentSub);
    }
  }
  return ids;
}

/** Created by this transaction (Yjs leaves new types out of `tx.changed`). */
function isNew(tx: Y.Transaction, item: Y.Item): boolean {
  return item.id.clock >= (tx.beforeState.get(item.id.client) ?? 0);
}

/**
 * The ids of the blocks a transaction changed, each once, in no set order.
 *
 * - A change inside an existing type (text typed, a mark, an attribute, a
 *   child added to or removed from it) names the nearest `blockContainer`
 *   at or above it: editing a nested child names the child only.
 * - Types created in the transaction are not in `tx.changed`; their parent
 *   is. Each live container inside such a new subtree is named too, so a new
 *   block (or a whole replaced fragment) is attributed to whoever wrote it.
 * - A deleted block names nothing itself: removing a top-level block changes
 *   only the root `blockGroup` (no container above it); removing a nested
 *   child names its parent, whose content did change.
 * - A change to a drawing's scene names the block showing that drawing (none
 *   when no block shows it).
 */
export function changedBlockIds(tx: Y.Transaction): string[] {
  const ids = new Set<string>();
  const fields = tx.doc.share.get(FIELDS);
  const drawings = tx.doc.share.get(DRAWINGS);
  if (drawings) {
    const changed = changedDrawingIds(tx, drawings);
    if (changed.size > 0) {
      const blocks = drawingBlocks(tx.doc);
      for (const drawingId of changed) {
        const id = blocks.get(drawingId);
        if (id) ids.add(id);
      }
    }
  }
  for (const [type, keys] of tx.changed) {
    if (fields && type === fields) {
      for (const key of keys) if (typeof key === 'string' && key !== '') ids.add(`field:${key}`);
      continue;
    }
    if (drawings && rootOf(type) === drawings) continue;
    if (isDeleted(type)) continue;
    const container = nearestContainer(type);
    if (container) {
      const id = container.getAttribute('id');
      if (typeof id === 'string' && id !== '') ids.add(id);
    }
    if (type instanceof Y.XmlElement || type instanceof Y.XmlFragment) {
      for (let item = type._start; item; item = item.right) {
        if (item.deleted || !isNew(tx, item)) continue;
        if (item.content instanceof Y.ContentType) collectContainers(item.content.type, ids);
      }
    }
  }
  return [...ids];
}

/** An empty paragraph in a block of its own. */
function isEmptyLine(type: AnyType): boolean {
  if (!(type instanceof Y.XmlElement) || type.nodeName !== BLOCK_CONTAINER || type.length !== 1) return false;
  const line = type.get(0);
  return line instanceof Y.XmlElement && line.nodeName === 'paragraph' && line.toArray().every((t) => t instanceof Y.XmlText && t.length === 0);
}

/** True when all the transaction did is add empty lines at the end of the page, as an editor does by itself once someone clicks in the text. */
function onlyEndLines(tx: Y.Transaction): boolean {
  if (tx.changed.size !== 1 || tx.deleteSet.clients.size > 0) return false;
  const [group] = tx.changed.keys();
  if (!(group instanceof Y.XmlElement) || parentOf(group) !== tx.doc.share.get(BLOCK_FRAGMENT)) return false;
  let added = false;
  for (let item = group._start; item; item = item.right) {
    if (item.deleted) continue;
    if (!isNew(tx, item)) {
      if (added) return false;
      continue;
    }
    if (!(item.content instanceof Y.ContentType) || !isEmptyLine(item.content.type)) return false;
    added = true;
  }
  return added;
}

/**
 * True when the transaction changed the page: its block fragment, its
 * `meta` map (the title), its `fields` map (collection field values) or its `drawings` map (drawing scenes). Other shared
 * types of the document are not page content and are not attributed, and neither is a change of comment marks only, or an
 * empty line at the end.
 */
/**
 * True when every item the transaction added or deleted is a `comment`
 * format (BlockNote's comment mark, its `orphan` flips included): a comment
 * is talk about the page, kept by the API, not a change to the page.
 */
function onlyCommentMarks(tx: Y.Transaction): boolean {
  // Structural, not `instanceof`: the document may come from another copy of Yjs. A format item's content has ref 6.
  const isCommentFormat = (s: Y.Item | Y.GC) => {
    const content = (s as { content?: { getRef?: () => number; key?: string } }).content;
    return content?.getRef?.() === 6 && content.key === 'comment';
  };
  let any = false;
  for (const [client, after] of tx.afterState) {
    const before = tx.beforeState.get(client) ?? 0;
    if (after <= before) continue;
    for (const struct of tx.doc.store.clients.get(client) ?? []) {
      if (struct.id.clock + struct.length <= before || struct.id.clock >= after) continue;
      if (!isCommentFormat(struct)) return false;
      any = true;
    }
  }
  let onlyComments = true;
  Y.iterateDeletedStructs(tx, tx.deleteSet, (struct) => {
    if (!isCommentFormat(struct as Y.Item)) onlyComments = false;
    any = true;
  });
  return any && onlyComments;
}

export function changesPage(tx: Y.Transaction): boolean {
  if (onlyCommentMarks(tx) || onlyEndLines(tx)) return false;
  const fragment = tx.doc.share.get(BLOCK_FRAGMENT);
  const meta = tx.doc.share.get(META);
  const fields = tx.doc.share.get(FIELDS);
  const drawings = tx.doc.share.get(DRAWINGS);
  for (const type of tx.changed.keys()) {
    const root = rootOf(type);
    if ((fragment && root === fragment) || (meta && root === meta) || (fields && root === fields) || (drawings && root === drawings)) {
      return true;
    }
  }
  return false;
}
