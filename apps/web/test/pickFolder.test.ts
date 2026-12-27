import { describe, expect, test } from 'vitest';
import { readDrop } from '../src/lib/pickFolder.js';

type Entry = { isFile: boolean; isDirectory: boolean; name: string };
const file = (name: string): Entry => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(new File(['x'], name)) }) as Entry;
const gone = (name: string): Entry => ({ isFile: true, isDirectory: false, name, file: (_: unknown, no: (e: Error) => void) => no(new Error('NotFoundError')) }) as Entry;
const folder = (name: string, inside: Entry[] | null): Entry =>
  ({
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      let left = inside;
      return { readEntries: (ok: (e: Entry[]) => void, no: (e: Error) => void) => (left ? (ok(left), (left = [])) : no(new Error('NotReadableError'))) };
    },
  }) as Entry;
const drop = (...entries: Entry[]) => ({ files: [], items: entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => e, getAsFile: () => null })) }) as unknown as DataTransfer;

describe('a dropped folder', () => {
  test('what cannot be read is named, and the rest is taken', async () => {
    const got = await readDrop(drop(folder('Photos', [file('a.png'), gone('b.png'), folder('Locked', null), file('c.png')]), gone('d.png')));
    expect(got.files.map((f) => [...f.path, f.file.name].join('/'))).toEqual(['Photos/a.png', 'Photos/c.png']);
    expect(got.folders).toEqual([['Photos'], ['Photos', 'Locked']]);
    expect(got.unread).toEqual(['b.png', 'Locked', 'd.png']);
  });
  test('nothing is said when everything could be read', async () => {
    expect(await readDrop(drop(folder('Photos', [file('a.png')])))).not.toHaveProperty('unread');
  });
});
