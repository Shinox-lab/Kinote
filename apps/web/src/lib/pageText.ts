import { useEffect, useState } from 'react';
import * as Y from 'yjs';
import { FIELDS_MAP } from '@kinote/contracts';

/** Elements that hold text or blocks and say nothing by themselves (as in packages/core/src/pageContent.ts). */
const FRAMES = new Set(['blockGroup', 'blockContainer', 'paragraph', 'hardBreak']);

function says(parent: Y.XmlFragment): boolean {
  return parent.toArray().some((node) => {
    if (node instanceof Y.XmlText) return (node.toDelta() as { insert?: unknown }[]).some((d) => typeof d.insert === 'string' && d.insert.trim() !== '');
    return node instanceof Y.XmlElement && (!FRAMES.has(node.nodeName) || says(node));
  });
}

/** Whether anything is written or shown on a page. One without is a plain folder. */
export function hasText(ydoc: Y.Doc): boolean {
  return ydoc.getMap(FIELDS_MAP).size > 0 || says(ydoc.getXmlFragment('document-store'));
}

/**
 * The same, for the page that is open: null until its text has come. A folder that gets its first words keeps showing its
 * contents while the page stays open, so the list does not go away under someone who is typing.
 */
export function useHasText(ydoc: Y.Doc | null, ready: boolean): boolean | null {
  const [answer, setAnswer] = useState<{ ydoc: Y.Doc; has: boolean } | null>(null);
  useEffect(() => {
    if (ydoc && ready) setAnswer((now) => (now?.ydoc === ydoc ? now : { ydoc, has: hasText(ydoc) }));
  }, [ydoc, ready]);
  return ydoc && answer?.ydoc === ydoc ? answer.has : null;
}
