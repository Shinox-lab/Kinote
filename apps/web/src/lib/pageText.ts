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

/** The words on a page, a line for each block that can hold some: what someone copies to keep them. */
export function plainText(ydoc: Y.Doc): string {
  const lines: string[] = [];
  const walk = (parent: Y.XmlFragment): string => {
    let words = '';
    for (const node of parent.toArray()) {
      if (node instanceof Y.XmlText) words += (node.toDelta() as { insert?: unknown }[]).map((d) => (typeof d.insert === 'string' ? d.insert : '')).join('');
      else if (node instanceof Y.XmlElement && node.nodeName === 'hardBreak') words += '\n';
      else if (node instanceof Y.XmlElement) {
        const holdsText = node.toArray().some((n) => n instanceof Y.XmlText);
        const own = walk(node);
        if (holdsText) lines.push(own);
      }
    }
    return words;
  };
  walk(ydoc.getXmlFragment('document-store'));
  return lines.join('\n');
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
