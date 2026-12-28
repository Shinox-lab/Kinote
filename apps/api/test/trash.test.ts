import { describe, test, expect } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditEvents, documents, enqueueJob, versions, withTenantTx } from '@kinote/db';
import type { Actor } from '@kinote/core';
import type { RestoreContentsResponse, TrashContentsResponse, TrashResponse } from '@kinote/contracts';
import { useTestDb, createAgent } from './support/testkit.js';
import { uploadRequest } from './support/multipart.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';
import { restoreContents, trashContents } from '../src/routes/trash.js';

const acts = (w: DriveWorld) => ({
  trash: async (ids: string[], by: Headers = w.headers): Promise<TrashContentsResponse> => w.ok(await w.call(by, 'POST', '/api/v1/contents/trash', { ids })),
  restore: async (ids: string[], by: Headers = w.headers): Promise<RestoreContentsResponse> => w.ok(await w.call(by, 'POST', '/api/v1/trash/restore', { ids })),
  list: async (by: Headers = w.headers, q = ''): Promise<TrashResponse> => w.ok(await w.call(by, 'GET', `/api/v1/trash${q ? `?q=${encodeURIComponent(q)}` : ''}`)),
});
/** Moves a delete back in time. */
const hoursAgo = (w: DriveWorld, id: string, hours: number) =>
  withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ archivedAt: new Date(Date.now() - hours * 3_600_000) }).where(eq(documents.trashId, id)));
const statuses = async (w: DriveWorld, id: string) => (await w.stored(id)).versions.map((v) => v.status);

describe('deleting', () => {
  useTestDb();

  test('takes everything inside at any depth, out of search at once, and lists it as one', async () => {
    const w = await driveWorld();
    const { trash, list } = acts(w);
    const parent = await w.page(w.docs, 'Parent');
    const folder = await w.page(w.docs, 'Contracts', parent, 'About them.');
    const sub = await w.page(w.docs, '2025', folder, 'Last year.');
    const file = await w.upload(w.docs, 'Lease.txt', sub);
    const earlier = await w.upload(w.docs, 'Old.txt', folder);
    await trash([earlier]);

    // Something inside a chosen folder goes with it.
    expect(await trash([file, folder])).toEqual({ trashed: [{ id: folder, title: 'Contracts', itemsInside: 2 }], failed: [] });
    expect(await w.titles(w.docs, parent)).toEqual([]);
    for (const id of [folder, sub, file]) {
      const s = await w.stored(id);
      expect(s.doc).toMatchObject({ trashId: folder, trashedByType: 'user', trashedBy: w.owner.userId, indexedVersionId: null, publishedVersionId: null });
      expect(s.doc.archivedAt).not.toBeNull();
      expect(s.chunks).toBe(0);
    }
    const { items, more } = await list();
    expect(more).toBe(false);
    expect(items.map((i) => [i.title, i.kind, i.itemsInside, i.folder, i.spaceName])).toEqual([
      ['Contracts', 'page', 2, 'Parent', 'Docs'],
      ['Old.txt', 'file', 0, 'Contracts', 'Docs'],
    ]);
    expect(items[0]!.deletedBy).toMatch(/^user-/);
    expect((await list(w.headers, 'old')).items.map((i) => i.title)).toEqual(['Old.txt']);
    expect((await list(w.headers, '%')).items).toEqual([]);
  });

  test("is all or nothing for each item, and says what stopped it", async () => {
    const w = await driveWorld();
    const { trash } = acts(w);
    const folder = await w.page(w.docs, 'Folder');
    const services = await w.page(w.docs, 'Services', folder);
    const beside = await w.page(w.docs, 'Beside', folder);
    const other = await w.page(w.docs, 'Other');
    await w.fix(services);
    const res = await trash([folder, other]);
    expect(res.trashed.map((t) => t.title)).toEqual(['Other']);
    expect(res.failed).toEqual([{ id: folder, title: 'Folder', error: 'folder_fixed', message: '“Services” inside it belongs to your website' }]);
    expect((await trash([services])).failed[0]!.message).toBe('it belongs to your website');
    expect((await w.stored(beside)).doc.archivedAt).toBeNull();
  });

  test('takes an editor; an old way of deleting still refuses a page with things in it', async () => {
    const w = await driveWorld();
    const { trash, list } = acts(w);
    const viewer = await w.person({ [w.docs]: 'viewer' });
    const stranger = await w.person({});
    const folder = await w.page(w.docs, 'Folder');
    const sub = await w.page(w.docs, 'Sub', folder);
    expect((await trash([folder], viewer.headers)).failed).toEqual([{ id: folder, title: 'Folder', error: 'forbidden', message: "you can't change it" }]);
    expect((await trash([folder], stranger.headers)).failed).toEqual([{ id: folder, title: '', error: 'document_not_found', message: 'it is no longer here' }]);
    expect((await w.call(w.headers, 'POST', `/api/v1/pages/${folder}/archive`)).json().error).toBe('has_children');
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/pages/${sub}/archive`));
    expect((await list()).items.map((i) => [i.title, i.itemsInside])).toEqual([['Sub', 0]]);
    expect((await trash([sub])).failed[0]).toMatchObject({ error: 'page_archived', message: 'it is in Trash' });
  });
});

describe('restoring', () => {
  useTestDb();

  test('brings back exactly what that delete took, to its folder, and into search', async () => {
    const w = await driveWorld();
    const { trash, restore, list } = acts(w);
    const parent = await w.page(w.docs, 'Parent');
    const folder = await w.page(w.docs, 'Folder', parent, 'Text.');
    const file = await w.upload(w.docs, 'a.txt', folder);
    const earlier = await w.upload(w.docs, 'earlier.txt', folder);
    const before = [await w.stored(folder), await w.stored(file)];
    await trash([earlier]);
    await trash([folder]);

    expect(await restore([folder])).toEqual({ restored: [{ id: folder, title: 'Folder', spaceId: w.docs, parentId: parent, place: 'Parent', waiting: false }], failed: [] });
    expect(await w.titles(w.docs, folder)).toEqual(['a.txt']);
    // A file can be opened again before search has caught up.
    expect((await w.stored(file)).doc.publishedVersionId).toBe(before[1]!.doc.publishedVersionId);
    await w.run();
    for (const [i, id] of [folder, file].entries()) {
      const now = await w.stored(id);
      expect(now.doc).toMatchObject({ archivedAt: null, trashId: null, trashedBy: null, trashedByType: null, indexedVersionId: before[i]!.doc.indexedVersionId, parentId: before[i]!.doc.parentId });
      expect(now.versions.map((v) => [v.id, v.status, v.withdrawnFrom])).toEqual(before[i]!.versions.map((v) => [v.id, 'indexed', null]));
      expect(now.chunks).toBe(before[i]!.chunks);
    }
    expect((await list()).items.map((i) => i.title)).toEqual(['earlier.txt']);
    // Asked twice (a double click), it answers the same and changes nothing.
    expect((await restore([folder])).restored[0]).toMatchObject({ id: folder, waiting: false });
  });

  test('something deleted before its folder comes back too when both are chosen, into it, in whichever order', async () => {
    const w = await driveWorld();
    const { trash, restore, list } = acts(w);
    const folder = await w.page(w.docs, 'Folder', null, 'Text.');
    const sub = await w.page(w.docs, 'Sub', folder);
    const file = await w.upload(w.docs, 'b.txt', sub);
    await trash([file]);
    await trash([sub]);
    await trash([folder]);

    const { restored, failed } = await restore([file, folder, sub]);
    expect(failed).toEqual([]);
    expect(restored.map((r) => [r.title, r.parentId])).toEqual([['Folder', null], ['Sub', folder], ['b.txt', sub]]);
    expect((await list()).items).toEqual([]);
  });

  test('goes to the top of the space when its folder is gone', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const folder = await w.page(w.docs, 'Folder');
    const file = await w.upload(w.docs, 'a.txt', folder);
    await trash([file]);
    await trash([folder]);
    expect((await restore([file])).restored).toEqual([{ id: file, title: 'a.txt', spaceId: w.docs, parentId: null, place: 'Docs', waiting: false }]);
  });

  test('a file keeps the name it was given', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const file = await w.upload(w.docs, 'scan001.txt');
    await w.ok(await w.app.inject({ method: 'PATCH', url: `/api/v1/files/${file}`, headers: w.headers, payload: { title: 'Lease.txt' } }));
    await trash([file]);
    await restore([file]);
    await w.run();
    expect((await w.stored(file)).doc.title).toBe('Lease.txt');
  });

  test('text a reviewer took out of search stays out', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const page = await w.page(w.docs, 'Wrong', null, 'Not true.');
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/pages/${page}/withdraw`));
    const file = await w.upload(w.docs, 'wrong.txt');
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/files/${file}/withdraw`));
    await trash([page, file]);
    expect((await restore([page, file])).restored.map((r) => r.waiting)).toEqual([false, false]);
    await w.run();
    expect([await statuses(w, page), await statuses(w, file)]).toEqual([['withdrawn'], ['withdrawn']]);
  });

  test('old text of a page that was emptied does not come back with it', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const page = await w.page(w.docs, 'Folder', null, 'Old words.');
    await withTenantTx(w.tenant.id, (tx) => tx.update(versions).set({ status: 'withdrawn', withdrawnFrom: 'indexed' }).where(eq(versions.documentId, page)));
    await trash([page]);
    await restore([page]);
    await w.run();
    expect(await statuses(w, page)).toEqual(['withdrawn']);
  });

  test('what an earlier Kinote deleted comes back too', async () => {
    const w = await driveWorld();
    const { trash, restore, list } = acts(w);
    const page = await w.page(w.docs, 'Page', null, 'Text.');
    const file = await w.upload(w.docs, 'a.txt');
    await trash([page, file]);
    await withTenantTx(w.tenant.id, async (tx) => {
      await tx.update(documents).set({ trashId: null, trashedBy: null, trashedByType: null });
      await tx.update(versions).set({ withdrawnFrom: null });
    });
    expect((await list()).items.map((i) => [i.title, i.deletedBy]).sort()).toEqual([['Page', null], ['a.txt', null]]);
    expect((await restore([page, file])).failed).toEqual([]);
    await w.run();
    expect([await statuses(w, page), await statuses(w, file)]).toEqual([['indexed'], ['indexed']]);
  });

  test('one restored by an old route leaves the rest of that delete to be found in Trash', async () => {
    const w = await driveWorld();
    const { trash, restore, list } = acts(w);
    const folder = await w.page(w.docs, 'Folder', null, 'Text.');
    const file = await w.upload(w.docs, 'a.txt', folder);
    await trash([folder]);
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/pages/${folder}/restore`));
    expect((await list()).items.map((i) => i.title)).toEqual(['a.txt']);
    expect((await restore([file])).restored[0]).toMatchObject({ place: 'Folder' });
  });
});

describe('restoring where review is needed', () => {
  useTestDb();

  /** A file and a page an editor wrote and a reviewer approved. */
  async function approved(w: DriveWorld) {
    const author = await w.person({ [w.strict]: 'editor' });
    const page = await w.page(w.strict, 'Prices', null, 'Facial 80.', author.headers);
    const file = await w.upload(w.strict, 'menu.txt', null, 'Menu words.', author.headers);
    for (const id of [page, file]) {
      const [v] = (await w.stored(id)).versions;
      await withTenantTx(w.tenant.id, (tx) => tx.update(versions).set({ status: 'indexing' }).where(eq(versions.id, v!.id)));
      await withTenantTx(w.tenant.id, (tx) => enqueueJob(tx, { tenantId: w.tenant.id, queue: 'version.index', idempotencyKey: `index:${v!.id}`, payload: { versionId: v!.id } }));
    }
    await w.run();
    expect([await statuses(w, page), await statuses(w, file)]).toEqual([['indexed'], ['indexed']]);
    return { page, file };
  }

  test('someone who can approve, and whoever deleted it within the hour, get it back as it was', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const { page, file } = await approved(w);
    const editor = await w.person({ [w.strict]: 'editor' });
    await trash([page, file], editor.headers);
    expect((await restore([page, file], editor.headers)).restored.map((r) => r.waiting)).toEqual([false, false]);
    await w.run();
    expect([await statuses(w, page), await statuses(w, file)]).toEqual([['indexed'], ['indexed']]);

    await trash([page], editor.headers);
    await hoursAgo(w, page, 30);
    expect((await restore([page])).restored[0]!.waiting).toBe(false);
    await w.run();
    expect(await statuses(w, page)).toEqual(['indexed']);
  });

  test('anyone else gets it waiting: another editor, or the same one later', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const { page, file } = await approved(w);
    const editor = await w.person({ [w.strict]: 'editor' });
    const second = await w.person({ [w.strict]: 'editor' });
    await trash([file], editor.headers);
    expect((await restore([file], second.headers)).restored[0]!.waiting).toBe(true);
    await trash([page], editor.headers);
    await hoursAgo(w, page, 2);
    expect((await restore([page], editor.headers)).restored[0]!.waiting).toBe(true);
    await w.run();
    for (const id of [page, file]) {
      expect(await statuses(w, id)).toEqual(['pending_review']);
      expect(await w.stored(id)).toMatchObject({ chunks: 0, doc: { indexedVersionId: null, publishedVersionId: null } });
    }
  });

  test('a change that waited waits again, beside the approved text; with someone else, only the newest waits', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const { file } = await approved(w);
    const editor = await w.person({ [w.strict]: 'editor' });
    await w.ok(await w.app.inject(uploadRequest(`/api/v1/files/${file}/versions`, editor.headers, { name: 'menu.txt', data: 'Newer words.' })));
    await w.run();
    expect(await statuses(w, file)).toEqual(['pending_review', 'indexed']);
    await trash([file], editor.headers);
    expect((await restore([file], editor.headers)).restored[0]!.waiting).toBe(false);
    await w.run();
    expect(await statuses(w, file)).toEqual(['pending_review', 'indexed']);

    const second = await w.person({ [w.strict]: 'editor' });
    await trash([file], editor.headers);
    expect((await restore([file], second.headers)).restored[0]!.waiting).toBe(true);
    await w.run();
    expect(await statuses(w, file)).toEqual(['pending_review', 'withdrawn']);
  });

  test('an agent never gets past review, not even for what it deleted', async () => {
    const w = await driveWorld();
    const { page } = await approved(w);
    const id = await createAgent(w.tenant.id, w.owner.userId);
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/spaces/${w.strict}/grants`, { principal_type: 'agent', principal_id: id, role: 'editor' }));
    const agent = { tenantId: w.tenant.id, principalType: 'agent', principalId: id, ownerId: w.owner.userId } as unknown as Actor;
    expect((await trashContents(agent, { ids: [page] })).trashed).toHaveLength(1);
    expect((await restoreContents(agent, { ids: [page] })).restored[0]!.waiting).toBe(true);
  });

  test('moved there while in Trash by someone who cannot approve, it waits', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const editor = await w.person({ [w.docs]: 'editor', [w.strict]: 'editor' });
    const folder = await w.page(w.docs, 'Folder');
    const file = await w.upload(w.docs, 'a.txt', folder);
    await trash([file], editor.headers);
    await w.ok(await w.call(editor.headers, 'POST', '/api/v1/contents/move', { ids: [folder], target_space_id: w.strict }));
    expect((await restore([file], editor.headers)).restored[0]).toMatchObject({ place: 'Folder', waiting: true });
    await w.run();
    expect(await statuses(w, file)).toEqual(['pending_review']);
  });
});

describe('the list', () => {
  useTestDb();

  test("shows only spaces the person can edit, and in the Inbox only their own", async () => {
    const w = await driveWorld();
    const { trash, list, restore } = acts(w);
    const p = await w.person({ [w.docs]: 'editor', [w.more]: 'viewer' });
    const mine = await w.page(w.inbox, 'Mine', null, '', p.headers);
    const items = [await w.page(w.docs, 'A'), await w.page(w.more, 'B'), await w.page(w.strict, 'C'), await w.page(w.inbox, 'D')];
    await trash(items);
    await trash([mine], p.headers);
    expect((await list(p.headers)).items.map((i) => i.title).sort()).toEqual(['A', 'Mine']);
    expect((await list()).items.map((i) => i.title).sort()).toEqual(['A', 'B', 'C', 'D']);
    expect((await restore([items[1]!], p.headers)).failed[0]).toMatchObject({ title: 'B', error: 'forbidden' });
    expect((await restore([items[2]!], p.headers)).failed[0]).toMatchObject({ title: '', error: 'document_not_found' });
  });

  test('each document that went or came back is on record', async () => {
    const w = await driveWorld();
    const { trash, restore } = acts(w);
    const folder = await w.page(w.docs, 'Folder');
    await w.upload(w.docs, 'a.txt', folder);
    await trash([folder]);
    await restore([folder]);
    const types = (await withTenantTx(w.tenant.id, (tx) => tx.select({ type: auditEvents.type }).from(auditEvents).where(and(eq(auditEvents.tenantId, w.tenant.id))))).map((e) => e.type);
    expect(['page.archived', 'file.archived', 'page.restored', 'file.restored'].filter((t) => !types.includes(t as never))).toEqual([]);
  });
});
