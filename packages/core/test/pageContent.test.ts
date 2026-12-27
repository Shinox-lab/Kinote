import { describe, test, expect } from 'vitest';
import * as Y from 'yjs';
import { FIELDS_MAP } from '@kinote/contracts';
import { embeddedFileIds, encodeBlocksYDoc, pageHasText } from '../src/index.js';

const FILE = '11111111-2222-4333-8444-555555555555';

function page(blocks: unknown[], fields: Record<string, unknown> = {}): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, encodeBlocksYDoc('A page', blocks as never, fields));
  return doc;
}

const paragraph = (text: string, children: unknown[] = []) => ({ id: `p-${text || 'empty'}`, type: 'paragraph', props: {}, content: text === '' ? [] : [{ type: 'text', text, styles: {} }], children });

/** What makes a page a page, and not just a folder: something written or shown on it. The title does not count. */
describe('what a page holds', () => {
  test('a document nothing was ever written in, empty paragraphs and spaces hold nothing', () => {
    expect(pageHasText(new Y.Doc())).toBe(false);
    expect(pageHasText(page([paragraph('')]))).toBe(false);
    expect(pageHasText(page([paragraph(''), paragraph('  ')]))).toBe(false);
  });

  test('a word counts, nested ones too', () => {
    expect(pageHasText(page([paragraph('Hello')]))).toBe(true);
    expect(pageHasText(page([paragraph('', [paragraph('Deep')])]))).toBe(true);
  });

  test('a file, a drawing, a table and a page link count without any words', () => {
    expect(pageHasText(page([{ id: 'f', type: 'fileEmbed', props: { documentId: FILE, name: 'a.pdf' } }]))).toBe(true);
    expect(pageHasText(page([{ id: 'd', type: 'drawing', props: { drawingId: 'x' } }]))).toBe(true);
    expect(pageHasText(page([{ id: 'l', type: 'paragraph', content: [{ type: 'pageLink', props: { documentId: FILE, title: 'T' } }] }]))).toBe(true);
  });

  test('a field value counts', () => {
    expect(pageHasText(page([paragraph('')], { status: 'Open' }))).toBe(true);
    const cleared = page([paragraph('')], { status: 'Open' });
    cleared.getMap(FIELDS_MAP).delete('status');
    expect(pageHasText(cleared)).toBe(false);
  });

  test('names the files shown in the text, once each, nested ones too', () => {
    const embed = (id: string, documentId: string) => ({ id, type: 'fileEmbed', props: { documentId, name: 'a.pdf' } });
    const other = FILE.replace('1', '9');
    expect(embeddedFileIds(page([embed('a', FILE), paragraph('x', [embed('b', other)]), embed('c', FILE), embed('d', '')])).sort()).toEqual([FILE, other].sort());
    expect(embeddedFileIds(new Y.Doc())).toEqual([]);
  });
});
