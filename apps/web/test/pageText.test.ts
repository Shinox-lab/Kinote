import * as Y from 'yjs';
import { describe, expect, test } from 'vitest';
import { pageHasText } from '../../../packages/core/src/pageContent.js';
import { hasText, plainText } from '../src/lib/pageText.js';

/** A page's live document holding these blocks. */
function doc(...blocks: [name: string, text?: string][]): Y.Doc {
  const ydoc = new Y.Doc();
  const group = new Y.XmlElement('blockGroup');
  ydoc.getXmlFragment('document-store').insert(0, [group]);
  for (const [name, text] of blocks) {
    const box = new Y.XmlElement('blockContainer');
    const block = new Y.XmlElement(name);
    group.push([box]);
    box.push([block]);
    if (text !== undefined) block.push([new Y.XmlText(text)]);
  }
  return ydoc;
}

describe('whether a page has text, as its editor has it now', () => {
  const cases: [string, Y.Doc, boolean][] = [
    ['nothing at all', new Y.Doc(), false],
    ['an empty line', doc(['paragraph', '']), false],
    ['spaces', doc(['paragraph', '  ']), false],
    ['words', doc(['paragraph', 'Hello']), true],
    ['a file shown in it', doc(['paragraph'], ['fileEmbed']), true],
  ];
  test.each(cases)('%s', (_, ydoc, expected) => {
    expect(hasText(ydoc)).toBe(expected);
    // The server decides the same for the folder's row.
    expect(pageHasText(ydoc)).toBe(expected);
  });
  test('a field value counts', () => {
    const ydoc = new Y.Doc();
    ydoc.getMap('fields').set('price', '12');
    expect(hasText(ydoc)).toBe(pageHasText(ydoc));
  });
});

test('the words of a page to copy: a line for each block, whatever it is', () => {
  expect(plainText(doc(['heading', 'Rent'], ['paragraph', 'Due on the 1st'], ['paragraph', ''], ['fileEmbed'], ['bulletListItem', 'Call Ana']))).toBe(
    'Rent\nDue on the 1st\n\nCall Ana'
  );
  expect(plainText(new Y.Doc())).toBe('');
});
