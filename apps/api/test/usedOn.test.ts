import { beforeEach, describe, expect, test } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { pages, withTenantTx } from '@kinote/db';
import { encodeBlocksYDoc } from '@kinote/core';
import { asUser, bootstrapTenant, useTestDb } from './support/testkit.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';

describe('where a file is used', () => {
  useTestDb();
  let w: DriveWorld;
  beforeEach(async () => {
    w = await driveWorld();
  });
  const show = (pageId: string, ...ids: string[]) =>
    withTenantTx(w.tenant.id, (tx) =>
      tx
        .update(pages)
        .set({ liveUpdatedAt: sql`now()`, ydocState: encodeBlocksYDoc('x', ids.map((id, i) => ({ id: `f${i}`, type: 'fileEmbed', props: { documentId: id, name: 'x' }, children: [] })) as never) })
        .where(eq(pages.documentId, pageId))
    );
  const usedOn = async (ids: string[], by: Headers = w.headers) => {
    const { pages: list, count, hidden } = await w.ok(await w.call(by, 'POST', '/api/v1/contents/used-on', { ids }));
    return { titles: list.map((p: { title: string }) => p.title), count, hidden };
  };
  const NOWHERE = { titles: [], count: 0, hidden: false };

  test('the pages that show it, by name; a page in Trash does not count', async () => {
    const file = await w.upload(w.docs, 'Menu.txt');
    const beta = await w.page(w.docs, 'Beta');
    const alpha = await w.page(w.more, 'Alpha');
    const gone = await w.page(w.docs, 'Gone');
    expect(await usedOn([file])).toEqual(NOWHERE);
    for (const id of [beta, alpha, gone]) await show(id, file);
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/trash', { ids: [gone] }));
    expect(await usedOn([file])).toEqual({ titles: ['Alpha', 'Beta'], count: 2, hidden: false });
  });

  test('for a folder: files at any depth in it, on pages outside it', async () => {
    const folder = await w.page(w.docs, 'Folder');
    const inner = await w.page(w.docs, 'Inner', folder);
    const deep = await w.upload(w.docs, 'Deep.txt', inner);
    const outside = await w.page(w.docs, 'Outside');
    await show(folder, deep);
    await show(inner, deep);
    expect(await usedOn([folder])).toEqual(NOWHERE);
    await show(outside, deep);
    expect(await usedOn([folder])).toEqual({ titles: ['Outside'], count: 1, hidden: false });
    expect(await usedOn([folder, outside])).toEqual(NOWHERE);
    expect((await usedOn([deep])).titles).toEqual(['Folder', 'Inner', 'Outside']);
  });

  test('at most twenty are named, and all are counted', async () => {
    const file = await w.upload(w.docs, 'Logo.txt');
    for (let i = 0; i < 22; i++) await show(await w.page(w.docs, `P${String(i).padStart(2, '0')}`), file);
    const res = await usedOn([file]);
    expect(res.titles).toHaveLength(20);
    expect(res.count).toBe(22);
  });

  test('pages the person cannot see are neither named nor counted, only said to be there', async () => {
    const file = await w.upload(w.docs, 'Menu.txt');
    await show(await w.page(w.docs, 'Open'), file);
    await show(await w.page(w.strict, 'Secret plan'), file);
    await show(await w.page(w.inbox, 'My notes'), file);
    const viewer = await w.person({ [w.docs]: 'viewer' });
    const editor = await w.person({ [w.docs]: 'editor' });
    for (const p of [viewer, editor]) expect(await usedOn([file], p.headers)).toEqual({ titles: ['Open'], count: 1, hidden: true });

    // The owner sees all of it, and nobody learns anything of a file they can't see.
    expect((await usedOn([file])).count).toBe(3);
    const stranger = await w.person({ [w.more]: 'editor' });
    expect(await usedOn([file], stranger.headers)).toEqual(NOWHERE);
    const other = await bootstrapTenant(w.app, { name: 'Other Co', slug: 'other-co' });
    expect(await usedOn([file], other.headers)).toEqual(NOWHERE);
    expect((await w.call(asUser(viewer), 'POST', '/api/v1/contents/used-on', { ids: [file] })).statusCode).toBeGreaterThanOrEqual(400);
  });

  test('wrong ids are refused', async () => {
    expect((await w.call(w.headers, 'POST', '/api/v1/contents/used-on', { ids: ['x'] })).statusCode).toBe(400);
  });
});
