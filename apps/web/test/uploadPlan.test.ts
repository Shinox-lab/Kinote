import { describe, expect, test } from 'vitest';
import type { ContentsItem } from '@kinote/contracts';
import { folderPlan, keepBothName, planUpload, type Clash, type ClashChoice, type Picked } from '../src/lib/uploadPlan.js';

const file = (name: string, text = name) => new File([text], name);
const at = (path: string, text?: string) => {
  const parts = path.split('/');
  return { file: file(parts.pop()!, text), path: parts };
};
const pick = (...paths: string[]): Picked => ({ files: paths.map((p) => at(p)), folders: [] });
const there = (over: Partial<ContentsItem>): ContentsItem =>
  ({ id: `id-${over.title}`, kind: 'file', icon: null, hasText: false, itemsInside: 0, inText: false, state: 'ok', changedAt: '', changedBy: null, versionId: null, sizeBytes: null, contentHash: null, fixed: false, fromSource: false, isCollection: false, title: '', ...over }) as ContentsItem;

/** A made-up Kinote: what each folder holds by its id (`top` for the target), and what the person answers. */
function io(folders: Record<string, ContentsItem[]>, answer: (c: Clash) => ClashChoice = () => 'keep') {
  const asked: Clash[][] = [];
  return {
    asked,
    maxBytes: 50 * 1024 * 1024,
    list: async (id: string | null) => folders[id ?? 'top'] ?? [],
    hash: async (f: File) => `hash:${await f.text()}`,
    ask: async (clashes: Clash[]) => {
      asked.push(clashes);
      return clashes.map(answer);
    },
  };
}
const summary = (plan: Awaited<ReturnType<typeof planUpload>>) => plan!.files.map((f) => [f.folder ? `${f.folder}/${f.name}` : f.name, f.outcome.do]);

describe('a second name', () => {
  test('counts up from what is taken, before the ending', () => {
    expect(keepBothName('Menu.pdf', new Set(['menu.pdf']))).toBe('Menu (2).pdf');
    expect(keepBothName('Menu.pdf', new Set(['menu.pdf', 'menu (2).pdf']))).toBe('Menu (3).pdf');
    expect(keepBothName('Menu (2).pdf', new Set(['menu (2).pdf']))).toBe('Menu (3).pdf');
    expect(keepBothName('.env', new Set(['.env']))).toBe('.env (2)');
    expect(keepBothName('Photos', new Set(['photos']))).toBe('Photos (2)');
  });
});

describe('a dropped folder', () => {
  test('makes folders parents first, keeps empty ones, and leaves out system files', () => {
    const plan = folderPlan({ files: [at('Photos/2025/a.png'), at('Photos/.DS_Store'), at('Photos/2025/._a.png'), at('Thumbs.db'), at('DESKTOP.INI')], folders: [['Photos'], ['Photos', 'Empty']] });
    expect(plan).toMatchObject({ folders: [{ key: 'Photos', name: 'Photos', parent: null }, { key: 'Photos/2025', name: '2025', parent: 'Photos' }, { key: 'Photos/Empty', name: 'Empty', parent: 'Photos' }] });
    expect('files' in plan && plan.files.map((f) => f.file.name)).toEqual(['a.png']);
  });

  test('is refused when it is too much', () => {
    expect(folderPlan({ files: Array.from({ length: 2001 }, (_, i) => at(`x/${i}.txt`)), folders: [] })).toEqual({ refusal: 'That is more than 2,000 files. Upload fewer at a time.' });
    const deep = Array.from({ length: 21 }, (_, i) => `d${i}`);
    expect(folderPlan({ files: [], folders: [deep] })).toEqual({ refusal: 'These folders go more than 20 levels deep.' });
    expect('files' in folderPlan({ files: [], folders: [deep.slice(1)] })).toBe(true);
  });
});

describe('before anything is sent', () => {
  test('a name that is taken, in any case, is asked about once for all of them', async () => {
    const world = io({ top: [there({ title: 'menu.PDF' }), there({ title: 'Synced.txt', fromSource: true }), there({ title: 'Twice.txt', id: '1' }), there({ title: 'twice.txt', id: '2' })] });
    const plan = await planUpload(pick('Menu.pdf', 'New.txt', 'Synced.txt', 'Twice.txt'), null, world);
    expect(world.asked).toHaveLength(1);
    expect(world.asked[0]).toEqual([
      { kind: 'file', name: 'Menu.pdf', canReplace: true },
      { kind: 'file', name: 'Synced.txt', canReplace: false },
      { kind: 'file', name: 'Twice.txt', canReplace: false },
    ]);
    expect(summary(plan)).toEqual([['Menu (2).pdf', 'send'], ['New.txt', 'send'], ['Synced (2).txt', 'send'], ['Twice (2).txt', 'send']]);
  });

  test('Replace and Skip', async () => {
    const taken = { top: [there({ title: 'A.txt' }), there({ title: 'B.txt' })] };
    const plan = await planUpload(pick('a.txt', 'b.txt'), null, io(taken, (c) => (c.name === 'a.txt' ? 'replace' : 'skip')));
    expect(plan!.files).toHaveLength(1);
    expect(plan!.files[0]).toMatchObject({ index: 0, outcome: { do: 'replace', id: 'id-A.txt' } });
  });

  test('closing the question sends nothing', async () => {
    const world = { ...io({ top: [there({ title: 'a.txt' })] }), ask: async () => null };
    expect(await planUpload(pick('a.txt', 'b.txt'), null, world)).toBeNull();
  });

  test('the same name and the same contents is already here, without a question', async () => {
    const world = io({ top: [there({ title: 'A.txt', contentHash: 'hash:same', sizeBytes: 4 })] });
    const plan = await planUpload({ files: [at('a.txt', 'same')], folders: [] }, null, world);
    expect(world.asked).toEqual([]);
    expect(plan!.files[0]!.outcome).toEqual({ do: 'already', id: 'id-A.txt' });
  });

  test('two of one name in the same drop are both kept, unless they are the same', async () => {
    const world = io({});
    const plan = await planUpload({ files: [at('a.txt', 'one'), at('A.txt', 'two')], folders: [] }, null, world);
    expect(world.asked).toEqual([]);
    expect(summary(plan)).toEqual([['a.txt', 'send'], ['A (2).txt', 'send']]);
  });

  test('too large and empty are said, not sent, and not asked about', async () => {
    const world = { ...io({ top: [there({ title: 'Video.mp4' })] }), maxBytes: 1024 };
    const plan = await planUpload({ files: [at('Video.mp4', 'x'.repeat(2048)), at('none.txt', '')], folders: [] }, null, world);
    expect(world.asked).toEqual([]);
    expect(plan!.files.map((f) => f.outcome)).toEqual([
      { do: 'refuse', message: 'Video.mp4 is 2 KB. Files can be up to 1 KB.' },
      { do: 'refuse', message: 'The file is empty.' },
    ]);
  });

  test('a folder that is there: add to it, and what is inside is looked at too', async () => {
    const world = io(
      { top: [there({ kind: 'page', title: 'photos', id: 'P' })], P: [there({ kind: 'page', title: '2025', id: 'Y' })], Y: [there({ title: 'a.png' })] },
      (c) => (c.kind === 'folder' ? 'add' : 'keep')
    );
    const plan = await planUpload(pick('Photos/2025/a.png', 'Photos/New/b.png'), null, world);
    expect(world.asked).toEqual([[{ kind: 'folder', name: 'Photos', canReplace: false }], [{ kind: 'file', name: 'a.png', canReplace: true }]]);
    expect(plan!.folders).toEqual([
      expect.objectContaining({ key: 'Photos', id: 'P' }),
      expect.objectContaining({ key: 'Photos/2025', id: 'Y' }),
      expect.objectContaining({ key: 'Photos/New', id: null }),
    ]);
    expect(summary(plan)).toEqual([['Photos/2025/a (2).png', 'send'], ['Photos/New/b.png', 'send']]);
  });

  test('a folder that is there: make another, or skip all of it', async () => {
    const taken = { top: [there({ kind: 'page', title: 'Photos', id: 'P' }), there({ title: 'Videos' })] };
    const another = await planUpload(pick('Photos/a.png', 'Videos/b.mp4'), null, io(taken));
    expect(another!.folders.map((f) => [f.name, f.id])).toEqual([['Photos (2)', null], ['Videos', null]]);
    const skipped = await planUpload({ files: [at('Photos/x/a.png'), at('b.png')], folders: [['Photos', 'Empty']] }, null, io(taken, () => 'skip'));
    expect(skipped!.folders).toEqual([]);
    expect(summary(skipped)).toEqual([['b.png', 'send']]);
  });

  test('when the folder cannot be read, the files go anyway: the server answers for itself', async () => {
    const world = { ...io({}), list: async () => Promise.reject(new Error('offline')) };
    expect(summary(await planUpload(pick('a.txt'), null, world))).toEqual([['a.txt', 'send']]);
  });
});

