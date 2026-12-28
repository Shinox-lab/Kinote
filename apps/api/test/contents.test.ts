import { describe, test, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { documents, pages, withTenantTx } from '@kinote/db';
import { encodeBlocksYDoc } from '@kinote/core';
import { useTestDb } from './support/testkit.js';
import { uploadRequest } from './support/multipart.js';
import { driveWorld } from './support/drivekit.js';

/** GET /api/v1/spaces/:id/contents: what one folder holds, with everything a row shows, and the way to it. */
describe('the contents of a folder', () => {
  useTestDb();

  test('the top of a space, and a folder in a folder with the way to it', async () => {
    const w = await driveWorld();
    const contracts = await w.page(w.docs, 'Contracts');
    const old = await w.page(w.docs, '2025', contracts);
    const lease = await w.upload(w.docs, 'Lease.txt', old, 'Rent is due monthly.');
    await w.page(w.docs, 'Handbook', null, 'How we work.');

    const top = await w.contents(w.docs);
    expect(top.space).toEqual({ id: w.docs, name: 'Docs', slug: 'docs', myRole: 'admin', reviewRequired: false });
    expect(top.path).toEqual([]);
    expect(top.items.map((i) => [i.title, i.kind, i.hasText, i.itemsInside, i.state]).sort()).toEqual([
      ['Contracts', 'page', false, 1, 'ok'],
      ['Handbook', 'page', true, 0, 'ok'],
    ]);

    const inside = await w.contents(w.docs, old);
    expect(inside.path.map((p) => [p.id, p.title])).toEqual([[contracts, 'Contracts'], [old, '2025']]);
    const { versions } = await w.stored(lease);
    expect(inside.items).toEqual([
      {
        id: lease, kind: 'file', title: 'Lease.txt', icon: null, hasText: true, itemsInside: 0, inText: false, state: 'ok',
        changedAt: versions[0]!.createdAt.toISOString(), changedBy: expect.stringMatching(/^user-/),
        versionId: versions[0]!.id, sizeBytes: 20, contentHash: versions[0]!.contentHash, fixed: false, fromSource: false, isCollection: false, thumbnail: 'none',
      },
    ]);
  });

  test('says which files have a small picture', async () => {
    const w = await driveWorld();
    await w.upload(w.docs, 'Plan.pdf', null, '%PDF-1.7\nFAKE-EXTRACT\nwords');
    await w.upload(w.docs, 'Odd.pdf', null, '%PDF-1.7\nnothing to read');
    await w.page(w.docs, 'Folder');
    const items = Object.fromEntries((await w.contents(w.docs)).items.map((i) => [i.title, i.thumbnail]));
    expect(items).toEqual({ Folder: null, 'Plan.pdf': 'ready', 'Odd.pdf': 'none' });
    const listed = await w.ok(await w.call(w.headers, 'GET', `/api/v1/spaces/${w.docs}/contents`));
    expect(listed.items.length).toBe(3);
  });

  test('leaves out what is deleted, and counts only what is there', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.docs, 'Folder');
    const gone = await w.page(w.docs, 'Gone', folder);
    await w.page(w.docs, 'Stays', folder);
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/pages/${gone}/archive`));
    expect(await w.titles(w.docs, folder)).toEqual(['Stays']);
    expect((await w.named('Folder', w.docs)).itemsInside).toBe(1);
  });

  test('says what is not plainly fine about a page or a file', async () => {
    const w = await driveWorld();
    await w.page(w.strict, 'Empty');
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/pages', { space_id: w.strict, title: 'Typed', slug: 'typed', markdown: 'Not sent yet.' }));
    await w.page(w.strict, 'Sent', null, 'Waiting text.');
    await w.upload(w.strict, 'Waiting.txt');
    const states = Object.fromEntries((await w.contents(w.strict)).items.map((i) => [i.title, i.state]));
    expect(states).toEqual({ Empty: 'ok', Typed: 'draft', Sent: 'review', 'Waiting.txt': 'review' });
  });

  test("a viewer gets a file's published version, and nothing of one that waits", async () => {
    const w = await driveWorld();
    const viewer = await w.person({ [w.strict]: 'viewer' });
    const editor = await w.person({ [w.strict]: 'editor' });
    const id = await w.upload(w.strict, 'Menu.txt', null, 'Old menu.', editor.headers);
    const waiting = await w.named('Menu.txt', w.strict, null, viewer.headers);
    expect(waiting).toMatchObject({ versionId: null, sizeBytes: null, contentHash: null });

    const [first] = (await w.stored(id)).versions;
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/versions/${first!.id}/approve`, {}));
    await w.run();
    await w.ok(await w.app.inject(uploadRequest(`/api/v1/files/${id}/versions`, editor.headers, { name: 'Menu.txt', data: 'The new and longer menu.' })));
    await w.run();
    expect(await w.named('Menu.txt', w.strict, null, viewer.headers)).toMatchObject({ versionId: first!.id, sizeBytes: 9, state: 'ok', contentHash: first!.contentHash });
    const mine = await w.named('Menu.txt', w.strict);
    expect(mine).toMatchObject({ sizeBytes: 24, state: 'review' });
    expect(mine.versionId).not.toBe(first!.id);
  });

  test("a folder in another space, a deleted one, a file and one nobody has are all 'not there'", async () => {
    const w = await driveWorld();
    const elsewhere = await w.page(w.more, 'Elsewhere');
    const gone = await w.page(w.docs, 'Gone');
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/pages/${gone}/archive`));
    const file = await w.upload(w.docs, 'a.txt');
    for (const parent of [elsewhere, gone, file, '11111111-2222-4333-8444-555555555555', 'nonsense']) {
      const res = await w.call(w.headers, 'GET', `/api/v1/spaces/${w.docs}/contents?parent=${parent}`);
      expect([res.statusCode, res.json().error], parent).toEqual([404, 'parent_not_found']);
    }
    const stranger = await w.person({});
    expect((await w.call(stranger.headers, 'GET', `/api/v1/spaces/${w.docs}/contents`)).statusCode).toBe(404);
  });

  test("in the Inbox a person sees only their own, and is told nothing of others' below", async () => {
    const w = await driveWorld();
    const member = await w.person({});
    const mine = await w.page(w.inbox, 'Mine', null, '', member.headers);
    await w.page(w.inbox, "Owner's");
    // An admin may put something under it; its creator still does not see that.
    await w.page(w.inbox, 'Under', mine);
    expect(await w.titles(w.inbox, null, member.headers)).toEqual(['Mine']);
    expect((await w.named('Mine', w.inbox, null, member.headers)).itemsInside).toBe(0);
  });

  test('something whose folder is not there any more is at the top, not lost', async () => {
    const w = await driveWorld();
    const elsewhere = await w.page(w.more, 'Elsewhere');
    const stray = await w.page(w.docs, 'Stray');
    await withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ parentId: elsewhere }).where(eq(documents.id, stray)));
    expect(await w.titles(w.docs)).toEqual(['Stray']);
    expect((await w.contents(w.docs, stray)).path.map((p) => p.title)).toEqual(['Stray']);
    expect((await w.named('Elsewhere', w.more)).itemsInside).toBe(0);
  });

  test("marks the files the folder's own text shows", async () => {
    const w = await driveWorld();
    const page = await w.page(w.docs, 'Trip', null, 'Photos.');
    const shown = await w.upload(w.docs, 'shown.txt', page);
    await w.upload(w.docs, 'beside.txt', page);
    await withTenantTx(w.tenant.id, (tx) =>
      tx.update(pages).set({ ydocState: encodeBlocksYDoc('Trip', [{ id: 'f', type: 'fileEmbed', props: { documentId: shown, name: 'shown.txt' }, children: [] }] as never) }).where(eq(pages.documentId, page)),
    );
    expect(Object.fromEntries((await w.contents(w.docs, page)).items.map((i) => [i.title, i.inText]))).toEqual({ 'shown.txt': true, 'beside.txt': false });
  });

  test("marks a partner's folder, which people can't change", async () => {
    const w = await driveWorld();
    const services = await w.page(w.docs, 'Services');
    await w.page(w.docs, 'Own');
    await w.fix(services);
    expect(Object.fromEntries((await w.contents(w.docs)).items.map((i) => [i.title, i.fixed]))).toEqual({ Services: true, Own: false });
  });
});

describe('making a folder', () => {
  useTestDb();

  test('two of the same name are two folders; the same request twice is one', async () => {
    const w = await driveWorld();
    const make = (body: object, by = w.headers) => w.call(by, 'POST', '/api/v1/contents/folders', { space_id: w.docs, name: 'Photos', ...body });
    const a = await w.ok(await make({}));
    const b = await w.ok(await make({}));
    expect(a.id).not.toBe(b.id);
    const inside = await w.ok(await make({ parent_id: a.id, client_ref: 'drop-1' }));
    expect((await w.ok(await make({ parent_id: a.id, client_ref: 'drop-1' }))).id).toBe(inside.id);
    expect(await w.titles(w.docs, a.id)).toEqual(['Photos']);
    expect(await w.named('Photos', w.docs, a.id)).toMatchObject({ kind: 'page', hasText: false, state: 'ok' });
  });

  test('takes an editor and a folder that is there', async () => {
    const w = await driveWorld();
    const viewer = await w.person({ [w.docs]: 'viewer' });
    const elsewhere = await w.page(w.more, 'Elsewhere');
    expect((await w.call(viewer.headers, 'POST', '/api/v1/contents/folders', { space_id: w.docs, name: 'X' })).statusCode).toBe(403);
    expect((await w.call(w.headers, 'POST', '/api/v1/contents/folders', { space_id: w.docs, parent_id: elsewhere, name: 'X' })).json().error).toBe('parent_not_found');
    expect((await w.call(w.headers, 'POST', '/api/v1/contents/folders', { space_id: w.docs, name: '  ' })).statusCode).toBe(400);
  });
});
