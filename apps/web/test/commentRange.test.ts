import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { expect, test } from 'vitest';
import { commentRange } from '../src/components/editor/commentRange.js';

const schema = new Schema({
  nodes: { doc: { content: 'block+' }, text: {}, p: { group: 'block', content: 'text*' }, code: { group: 'block', content: 'text*', marks: '' } },
  marks: { comment: {} },
});
const doc = (...lines: [string, string][]) => schema.node('doc', null, lines.map(([type, words]) => schema.node(type, null, words ? [schema.text(words)] : [])));
/** The words a comment is about, with the selection at `from`..`to`. */
function about(d: ReturnType<typeof doc>, from: number, to = from) {
  const state = EditorState.create({ doc: d, selection: TextSelection.create(d, from, to) });
  const range = commentRange(state);
  return range && d.textBetween(range.from, range.to);
}

test('the words selected', () => {
  expect(about(doc(['p', 'Door at ten.']), 1, 5)).toBe('Door');
});

test('the line the cursor is in', () => {
  expect(about(doc(['p', 'Lights on.'], ['p', 'Door at ten.']), 16)).toBe('Door at ten.');
});

test('on an empty line, or in code that cannot be marked, the nearest line above with words; then the first below', () => {
  expect(about(doc(['p', 'Lights on.'], ['p', '']), 13)).toBe('Lights on.');
  expect(about(doc(['p', 'Lights on.'], ['code', 'x = 1']), 14)).toBe('Lights on.');
  expect(about(doc(['p', ''], ['p', 'Door at ten.']), 1)).toBe('Door at ten.');
  // Only spaces are selected: the line they are in.
  expect(about(doc(['p', 'Door at ten.']), 5, 6)).toBe('Door at ten.');
});

test('nothing where there are no words', () => {
  expect(about(doc(['p', ''], ['code', 'x']), 1)).toBeNull();
});
