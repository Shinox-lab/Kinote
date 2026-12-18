import { describe, test, expect } from 'vitest';
import type { FieldDef } from '@kinote/contracts';
import { collectionCsv } from '../src/export/csv.js';

const def = (name: string, type: FieldDef['type']): FieldDef => ({ id: name, name, type, options: {}, position: 'a0' });

/** A collection's rows also go out as CSV, which Notion turns into a database. */
describe('collectionCsv', () => {
  test('header row, then one row per page', () => {
    const csv = collectionCsv([def('Stage', 'select'), def('Won', 'checkbox')], [
      { title: 'Acme', path: 'Eng/Customers/Acme.md', values: { Stage: 'Signed', Won: true } },
    ]);
    expect(csv).toBe('Title,Path,Stage,Won\r\nAcme,Eng/Customers/Acme.md,Signed,true\r\n');
  });

  test('quotes commas, quotes and newlines; joins lists', () => {
    const csv = collectionCsv([def('Note', 'text'), def('Tags', 'multi_select')], [
      { title: 'A, B', path: 'x.md', values: { Note: 'say "hi"\nthen go', Tags: ['red', 'blue'] } },
    ]);
    expect(csv).toBe('Title,Path,Note,Tags\r\n"A, B",x.md,"say ""hi""\nthen go","red, blue"\r\n');
  });

  test('a missing value is an empty cell', () => {
    expect(collectionCsv([def('Stage', 'select')], [{ title: 'A', path: 'a.md', values: {} }])).toBe('Title,Path,Stage\r\nA,a.md,\r\n');
  });
});
