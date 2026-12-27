import { beforeEach, describe, expect, test } from 'vitest';
import { asUser, bootstrapTenant, useTestDb } from './support/testkit.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';

// Enough of a PNG for the server to know one by its first bytes.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) as unknown as string;

describe('finding pages and files by name', () => {
  useTestDb();
  let w: DriveWorld;
  beforeEach(async () => {
    w = await driveWorld();
  });
  const find = async (q: string, type = 'any', by: Headers = w.headers) => w.ok(await w.call(by, 'GET', `/api/v1/find?q=${encodeURIComponent(q)}&type=${type}`));
  const titles = async (...args: Parameters<typeof find>) => (await find(...args)).map((r: { title: string }) => r.title);

  test('the best match first, with where it is; pages, files or pictures only', async () => {
    const folder = await w.page(w.docs, 'Front desk');
    const photo = await w.upload(w.docs, 'Desk photo.png', folder, PNG);
    await w.upload(w.docs, 'Desk.txt');
    await w.page(w.more, 'Desk');
    expect((await titles('desk'))[0]).toBe('Desk');
    expect((await titles('desk')).sort()).toEqual(['Desk', 'Desk photo.png', 'Desk.txt', 'Front desk']);
    expect((await titles('desk', 'page')).sort()).toEqual(['Desk', 'Front desk']);
    expect((await titles('desk', 'file')).sort()).toEqual(['Desk photo.png', 'Desk.txt']);
    expect(await find('desk', 'picture')).toEqual([{ id: photo, kind: 'file', title: 'Desk photo.png', icon: null, spaceId: w.docs, within: 'Docs › Front desk' }]);
    // With no words: the newest.
    expect((await titles('', 'file'))[0]).toBe('Desk.txt');
    expect(await titles('100%_nothing')).toEqual([]);
  });

  test('at most twenty', async () => {
    for (let i = 0; i < 22; i++) await w.page(w.docs, `Note ${i}`);
    expect(await titles('note')).toHaveLength(20);
  });

  test('only what the person may open', async () => {
    await w.page(w.docs, 'Plan open');
    await w.page(w.strict, 'Plan secret');
    await w.page(w.inbox, 'Plan unplaced');
    const waiting = await w.upload(w.docs, 'Plan gone.png', null, PNG);
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/trash', { ids: [waiting] }));
    const viewer = await w.person({ [w.docs]: 'viewer' });
    const editor = await w.person({ [w.docs]: 'editor' });
    for (const p of [viewer, editor]) expect(await titles('plan', 'any', p.headers)).toEqual(['Plan open']);
    expect((await titles('plan')).sort()).toEqual(['Plan open', 'Plan secret', 'Plan unplaced']);
    const other = await bootstrapTenant(w.app, { name: 'Other Co', slug: 'other-co' });
    expect(await titles('plan', 'any', other.headers)).toEqual([]);
    expect((await w.call(asUser(viewer), 'GET', '/api/v1/find?q=plan')).statusCode).toBeGreaterThanOrEqual(400);
  });

  test('a picture that waits for review is no picture to a viewer', async () => {
    const viewer = await w.person({ [w.strict]: 'viewer' });
    const editor = await w.person({ [w.strict]: 'editor' });
    await w.upload(w.strict, 'Plan.png', null, PNG, editor.headers);
    expect(await titles('plan', 'picture', viewer.headers)).toEqual([]);
    expect(await titles('plan', 'picture', editor.headers)).toEqual(['Plan.png']);
  });

  test('wrong questions are refused', async () => {
    expect((await w.call(w.headers, 'GET', '/api/v1/find?type=space')).statusCode).toBe(400);
  });
});
