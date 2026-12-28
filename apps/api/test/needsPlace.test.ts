import { describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { captureFacts, captures, documents, withTenantTx } from '@kinote/db';
import { useTestDb } from './support/testkit.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';

/** GET /api/v1/needs-place: what a person still has to find a place for. */
describe('what needs a place', () => {
  useTestDb();

  const list = async (w: DriveWorld, by: Headers = w.headers) => w.ok(await w.call(by, 'GET', '/api/v1/needs-place'));
  const titles = async (w: DriveWorld, by: Headers = w.headers) => ((await list(w, by)).items as { title: string }[]).map((i) => i.title);
  type NewCapture = typeof captures.$inferInsert;
  const capture = (w: DriveWorld, senderId: string, more: Partial<NewCapture>) =>
    withTenantTx(w.tenant.id, async (tx) => (await tx.insert(captures).values({ tenantId: w.tenant.id, senderType: 'user', senderId, channel: 'console', text: 'x', status: 'done', ...more }).returning())[0]!);

  test("a person's own things without a place, newest first; an admin's list has nobody else's either", async () => {
    const w = await driveWorld();
    const member = await w.person({});
    expect(await list(w, member.headers)).toEqual({ items: [], total: 0, fromCapture: 0 });
    await w.page(w.inbox, 'Mine', null, '', member.headers);
    const later = await w.upload(w.inbox, 'Mine later.txt', null, 'Some words.', member.headers);
    await w.page(w.inbox, "Owner's");
    await w.page(w.docs, 'Placed', null, '', w.headers);

    const mine = await list(w, member.headers);
    expect(mine.items.map((i: { title: string }) => i.title)).toEqual(['Mine later.txt', 'Mine']);
    expect(mine.total).toBe(2);
    expect(mine.items[0]).toMatchObject({ id: later, kind: 'file', spaceId: w.inbox, itemsInside: 0, reason: null });
    expect(await titles(w)).toEqual(["Owner's"]);
  });

  test('what is inside something without a place goes with it, and what was deleted or placed is gone', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.inbox, 'Folder');
    await w.page(w.inbox, 'Inside', folder);
    const gone = await w.page(w.inbox, 'Gone');
    const placed = await w.page(w.inbox, 'Placed');
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/trash', { ids: [gone] }));
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/move', { ids: [placed], target_space_id: w.docs, target_parent_id: null }));
    const { items, total } = await list(w);
    expect(items.map((i: { title: string; itemsInside: number }) => [i.title, i.itemsInside])).toEqual([['Folder', 1]]);
    expect(total).toBe(1);
  });

  test('a file Capture is still working on is not listed; once left, it is, with the reason', async () => {
    const w = await driveWorld();
    const file = await w.upload(w.inbox, 'Note.txt');
    const { id } = await capture(w, w.owner.userId, { fileId: file, status: 'routing' });
    expect(await titles(w)).toEqual([]);
    await withTenantTx(w.tenant.id, (tx) => tx.update(captures).set({ status: 'done', fileOutcome: 'inbox', fileReason: 'No clear place for it.' }).where(eq(captures.id, id)));
    expect((await list(w)).items).toEqual([expect.objectContaining({ title: 'Note.txt', reason: 'No clear place for it.' })]);
  });

  test("counts what Capture could not place, the person's own alone", async () => {
    const w = await driveWorld();
    const member = await w.person({});
    await capture(w, member.userId, { shape: 'document', documentOutcome: 'needs_home', documentTitle: 'A note' });
    const { id } = await capture(w, member.userId, {});
    await withTenantTx(w.tenant.id, (tx) => tx.insert(captureFacts).values([
      { tenantId: w.tenant.id, captureId: id, ordinal: 0, statement: 'Closed on Monday.', kind: 'new', outcome: 'needs_home' },
      { tenantId: w.tenant.id, captureId: id, ordinal: 1, statement: 'Open on Sunday.', kind: 'new', outcome: 'applied' },
    ]));
    expect((await list(w, member.headers)).fromCapture).toBe(2);
    expect((await list(w)).fromCapture).toBe(0);
  });

  test('something whose folder is no longer there is listed too', async () => {
    const w = await driveWorld();
    const elsewhere = await w.page(w.docs, 'Elsewhere');
    const stray = await w.page(w.inbox, 'Stray');
    await withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ parentId: elsewhere }).where(eq(documents.id, stray)));
    expect(await titles(w)).toEqual(['Stray']);
  });
});
