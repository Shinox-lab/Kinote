import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { createServerEditor } from '@kinote/shared';
import { changesPage } from '../src/attribution.js';
import { BLOCK_FRAGMENT, readBlocks, writeBlocks } from './support/blocks.js';

const editor = createServerEditor();

function page() {
  const doc = editor.blocksToYDoc([{ type: 'paragraph', content: 'Hello world' } as any], BLOCK_FRAGMENT);
  const find = (n: Y.XmlFragment | Y.XmlElement): Y.XmlText | undefined => {
    for (const c of n.toArray()) {
      if (c instanceof Y.XmlText) return c;
      const f = c instanceof Y.XmlElement ? find(c) : undefined;
      if (f) return f;
    }
  };
  return { doc, text: find(doc.getXmlFragment(BLOCK_FRAGMENT))! };
}

/** Whether each transaction `fn` makes changes the page, judged as it happens (as the recorder does). */
function changesOf(doc: Y.Doc, fn: () => void): boolean[] {
  const seen: boolean[] = [];
  const on = (tx: Y.Transaction) => seen.push(changesPage(tx));
  doc.on('afterTransaction', on);
  fn();
  doc.off('afterTransaction', on);
  return seen;
}

describe('comment marks are not page edits', () => {
  test('adding, flipping and removing a comment mark changes nothing on the page', () => {
    const { doc, text } = page();
    const changes = changesOf(doc, () => {
      text.format(0, 5, { comment: { threadId: 't1', orphan: false } });
      text.format(0, 5, { comment: { threadId: 't1', orphan: true } });
      text.format(0, 5, { comment: null });
    });
    expect(changes).toEqual([false, false, false]);
  });

  test('bold, or typing, is still an edit', () => {
    const { doc, text } = page();
    const changes = changesOf(doc, () => {
      text.format(0, 5, { bold: true });
      text.insert(0, 'Oh ');
    });
    expect(changes).toEqual([true, true]);
  });

  test('a comment mark in the same transaction as typing is an edit', () => {
    const { doc, text } = page();
    const changes = changesOf(doc, () => {
      doc.transact(() => {
        text.format(0, 5, { comment: { threadId: 't1', orphan: false } });
        text.insert(11, '!');
      });
    });
    expect(changes).toEqual([true]);
  });
});

describe('an empty line at the end, which an editor adds by itself, is not a page edit', () => {
  const line = (id: string, text = '') => ({ id, type: 'paragraph', text });

  test('at the end only, and only while it is empty', () => {
    const { doc } = page();
    const blocks = readBlocks(doc);
    expect(changesOf(doc, () => writeBlocks(doc, [...blocks, line('end')]))).toEqual([false]);
    expect(changesOf(doc, () => writeBlocks(doc, [...blocks, line('end', 'x')]))).toEqual([true]);
  });

  test('one between other lines is an edit, and so is one with words', () => {
    const one = page();
    expect(changesOf(one.doc, () => writeBlocks(one.doc, [line('top'), ...readBlocks(one.doc)]))).toEqual([true]);
    const two = page();
    expect(changesOf(two.doc, () => writeBlocks(two.doc, [...readBlocks(two.doc), line('end', 'Words')]))).toEqual([true]);
  });
});
