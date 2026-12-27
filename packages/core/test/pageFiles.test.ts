import { beforeEach, describe, expect, test } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { pageFiles, pages, withTenantTx } from '@kinote/db';
import { encodeBlocksYDoc, settlePageFiles } from '../src/index.js';
import { useTestDb } from '../../../apps/api/test/support/testkit.js';
import { driveWorld, type DriveWorld } from '../../../apps/api/test/support/drivekit.js';

const A = 'aaaaaaaa-2222-4333-8444-555555555555';
const B = 'BBBBBBBB-2222-4333-8444-555555555555';

/** Which files a page shows, kept beside the page so that "where is this file used" need not open every page. */
describe('the files a page shows', () => {
  useTestDb();
  let w: DriveWorld;
  let page: string;
  beforeEach(async () => {
    w = await driveWorld();
    page = await w.page(w.docs, 'Trip');
  });
  const show = (...ids: string[]) =>
    withTenantTx(w.tenant.id, (tx) =>
      tx
        .update(pages)
        .set({ liveUpdatedAt: sql`now()`, ydocState: encodeBlocksYDoc('Trip', ids.map((id, i) => ({ id: `f${i}`, type: 'fileEmbed', props: { documentId: id, name: 'x' }, children: [] })) as never) })
        .where(eq(pages.documentId, page))
    );
  const listed = () => withTenantTx(w.tenant.id, async (tx) => (await tx.select().from(pageFiles).where(eq(pageFiles.pageId, page))).map((r) => r.fileId).sort());
  const settle = (ids?: string[]) => withTenantTx(w.tenant.id, (tx) => settlePageFiles(tx, w.tenant.id, ids ? { pageIds: ids } : { most: 10 }));

  test('are listed once, ones taken out go, and what is no id is left out', async () => {
    await show(A, B, A, 'not-an-id');
    expect(await settle([page])).toBe(1);
    expect(await listed()).toEqual([A, B.toLowerCase()].sort());
    // Nothing changed since: it is not opened again.
    expect(await settle([page])).toBe(0);
    await show(A);
    expect(await settle()).toBe(1);
    expect(await listed()).toEqual([A]);
  });

  test('a page that cannot be opened does not hold up the others', async () => {
    await withTenantTx(w.tenant.id, (tx) => tx.update(pages).set({ ydocState: Buffer.from([1, 2, 3]), liveUpdatedAt: sql`now()` }).where(eq(pages.documentId, page)));
    await settle();
    expect(await settle()).toBe(0);
    expect(await listed()).toEqual([]);
  });
});
