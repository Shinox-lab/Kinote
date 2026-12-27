import { describe, test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { useTestDb } from './support/testkit.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';

/** POST /api/v1/contents/move: many at once, each by itself, saying where each was and why any stayed. */
describe('moving several things at once', () => {
  useTestDb();
  const move = async (w: DriveWorld, ids: string[], spaceId: string, parentId: string | null = null, by: Headers = w.headers) =>
    w.ok(await w.call(by, 'POST', '/api/v1/contents/move', { ids, target_space_id: spaceId, target_parent_id: parentId }));

  test('pages and files together, saying where each was', async () => {
    const w = await driveWorld();
    const from = await w.page(w.docs, 'From');
    const to = await w.page(w.docs, 'To');
    const page = await w.page(w.docs, 'Page', from, 'Text.');
    const file = await w.upload(w.docs, 'a.txt', from);
    const res = await move(w, [page, file], w.docs, to);
    expect(res).toEqual({
      moved: [
        { id: page, title: 'Page', fromSpaceId: w.docs, fromParentId: from, canUndo: true },
        { id: file, title: 'a.txt', fromSpaceId: w.docs, fromParentId: from, canUndo: true },
      ],
      failed: [],
    });
    expect(await w.titles(w.docs, to)).toEqual(['Page', 'a.txt'].sort());
    expect(await w.titles(w.docs, from)).toEqual([]);
  });

  test('something in a chosen folder goes with the folder, not beside it', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.docs, 'Folder');
    const sub = await w.page(w.docs, 'Sub', folder);
    const deep = await w.upload(w.docs, 'deep.txt', sub);
    const res = await move(w, [deep, folder, folder], w.more);
    expect(res.moved.map((m: { id: string }) => m.id)).toEqual([folder]);
    expect(await w.titles(w.more)).toEqual(['Folder']);
    expect(await w.titles(w.more, sub)).toEqual(['deep.txt']);
  });

  test('one that cannot go is named with the reason, and the rest go', async () => {
    const w = await driveWorld();
    const services = await w.page(w.docs, 'Services');
    await w.fix(services);
    const own = await w.page(w.docs, 'Own');
    const target = await w.page(w.docs, 'Target');
    const inTarget = await w.page(w.docs, 'Inner', target);
    const missing = randomUUID();
    const res = await move(w, [services, own, missing], w.docs, inTarget);
    expect(res.moved.map((m: { title: string }) => m.title)).toEqual(['Own']);
    expect(res.failed).toEqual([
      { id: services, title: 'Services', error: 'folder_fixed', message: 'it belongs to your website' },
      { id: missing, title: '', error: 'document_not_found', message: 'it is no longer here' },
    ]);
    expect((await move(w, [target], w.docs, inTarget)).failed).toEqual([{ id: target, title: 'Target', error: 'parent_cycle', message: "it can't go inside itself" }]);
  });

  test("someone else's file is not theirs to move, nor to know the name of", async () => {
    const w = await driveWorld();
    const p = await w.person({ [w.docs]: 'editor' });
    const hidden = await w.upload(w.more, 'secret.txt');
    const res = await move(w, [hidden], w.docs, null, p.headers);
    expect(res.failed).toEqual([{ id: hidden, title: '', error: 'document_not_found', message: 'it is no longer here' }]);
  });

  test('says undo would not put it back where that is so', async () => {
    const w = await driveWorld();
    const editor = await w.person({ [w.docs]: 'editor', [w.strict]: 'editor' });
    const reviewer = await w.person({ [w.docs]: 'editor', [w.strict]: 'reviewer' });
    const undoable = async (spaceId: string, target: string, by: Headers) => {
      const id = await w.page(spaceId, 'P', null, 'Text.');
      return (await move(w, [id], target, null, by)).moved[0].canUndo;
    };
    // Into review it leaves search; out of it, coming back would send it to review.
    expect(await undoable(w.docs, w.strict, editor.headers)).toBe(false);
    expect(await undoable(w.strict, w.docs, editor.headers)).toBe(false);
    expect(await undoable(w.docs, w.strict, reviewer.headers)).toBe(true);
    expect(await undoable(w.docs, w.more, w.headers)).toBe(true);
  });

  test('a place that is not there or not theirs fails the whole request; so do too many', async () => {
    const w = await driveWorld();
    const viewer = await w.person({ [w.docs]: 'editor', [w.more]: 'viewer' });
    const id = await w.page(w.docs, 'P');
    const call = (by: Headers, body: object) => w.call(by, 'POST', '/api/v1/contents/move', { ids: [id], target_space_id: w.docs, ...body });
    expect((await call(viewer.headers, { target_space_id: w.more })).statusCode).toBe(403);
    expect((await call(w.headers, { target_parent_id: randomUUID() })).json().error).toBe('parent_not_found');
    expect((await call(w.headers, { ids: Array.from({ length: 201 }, () => randomUUID()) })).statusCode).toBe(400);
    expect((await call(w.headers, { ids: [] })).statusCode).toBe(400);
  });

  test('left where it is, a file from a source stays tied to it', async () => {
    const w = await driveWorld();
    const id = await w.upload(w.docs, 'a.txt');
    const res = await move(w, [id], w.docs, null);
    expect(res.moved).toEqual([{ id, title: 'a.txt', fromSpaceId: w.docs, fromParentId: null, canUndo: false }]);
  });
});
