import { describe, test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { documents, withTenantTx } from '@kinote/db';
import type { Actor } from '@kinote/core';
import { useTestDb, createAgent } from './support/testkit.js';
import { uploadRequest } from './support/multipart.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';
import { uploadFile } from '../src/routes/files.js';
import { bytesFile } from '../src/uploadedFile.js';

const send = (w: DriveWorld, file: { name: string; data: string | Uint8Array }, fields: Record<string, string> = {}, by: Headers = w.headers) =>
  w.app.inject(uploadRequest('/api/v1/files', by, file, { space_id: w.docs, ...fields }));
const files = (w: DriveWorld) => withTenantTx(w.tenant.id, (tx) => tx.select().from(documents).where(eq(documents.kind, 'file')));

describe('uploading any type of file', () => {
  useTestDb();

  test('what Kinote cannot read is kept, and only ever downloaded', async () => {
    const w = await driveWorld();
    for (const [name, data] of [
      ['Photos.zip', 'PK\u0003\u0004 whatever'],
      ['logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      ['page.pdf', '<!doctype html><script>alert(1)</script>'],
      ['README', 'no extension'],
      ['old.doc', 'something'],
    ] as const) {
      const res = await send(w, { name, data });
      expect(res.statusCode, res.body).toBe(201);
      const { document, version } = res.json();
      expect(version).toMatchObject({ status: 'stored', mimeType: 'application/octet-stream', fileName: name, hasText: false });
      expect(document.title).toBe(name);
      for (const q of ['', '?inline=1']) {
        const got = await w.app.inject({ method: 'GET', url: `/api/v1/versions/${version.id}/file${q}`, headers: w.headers });
        expect(got.headers).toMatchObject({ 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' });
        expect(got.headers['content-disposition']).toMatch(/^attachment;/);
        expect(got.body).toBe(data);
      }
    }
    expect((await send(w, { name: 'empty.zip', data: '' })).json().error).toBe('empty_file');
    expect((await w.named('Photos.zip', w.docs)).state).toBe('ok');
  });

  test('a new version may be any type too', async () => {
    const w = await driveWorld();
    const id = await w.upload(w.docs, 'a.txt');
    const res = await w.app.inject(uploadRequest(`/api/v1/files/${id}/versions`, w.headers, { name: 'a.zip', data: 'zip' }));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().version).toMatchObject({ number: 2, status: 'stored', mimeType: 'application/octet-stream' });
  });

  test('it waits where review is needed', async () => {
    const w = await driveWorld();
    const editor = await w.person({ [w.strict]: 'editor' });
    const res = await send(w, { name: 'a.zip', data: 'zip' }, { space_id: w.strict }, editor.headers);
    expect(res.json().version.status).toBe('pending_review');
  });

  test("an agent's upload is still refused", async () => {
    const w = await driveWorld();
    const id = await createAgent(w.tenant.id, w.owner.userId);
    await w.ok(await w.call(w.headers, 'POST', `/api/v1/spaces/${w.docs}/grants`, { principal_type: 'agent', principal_id: id, role: 'editor' }));
    const agent: Actor = { tenantId: w.tenant.id, principalType: 'agent', principalId: id, owner: { userId: w.owner.userId, tenantRole: 'owner' } };
    await expect(uploadFile(agent, { fields: { space_id: w.docs }, file: bytesFile('a.zip', Buffer.from('zip')) }, { storage: w.storage })).rejects.toMatchObject({ code: 'unsupported_file_type' });
  });
});

describe('where an upload lands', () => {
  useTestDb();

  test('the same bytes elsewhere in the space make a file where they were put; the same name there is already here', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.docs, 'Folder');
    const first = (await send(w, { name: 'Lease.txt', data: 'same' })).json();
    const inFolder = await send(w, { name: 'Lease.txt', data: 'same' }, { parent_id: folder });
    expect(inFolder.statusCode).toBe(201);
    expect(inFolder.json().document.parentId).toBe(folder);
    const otherName = await send(w, { name: 'Lease (2).txt', data: 'same' });
    expect(otherName.statusCode).toBe(201);
    const again = await send(w, { name: 'LEASE.txt', data: 'same' });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ unchanged: true, document: { id: first.document.id } });
    expect(await files(w)).toHaveLength(3);
  });

  test('a repeat of one upload answers the file it made', async () => {
    const w = await driveWorld();
    const other = await w.person({ [w.docs]: 'editor' });
    const client_ref = randomUUID();
    const first = await send(w, { name: 'a.txt', data: 'one' }, { client_ref, copy: 'true' });
    expect(first.statusCode, first.body).toBe(201);
    const id = first.json().document.id;
    // Renamed and moved since: still the same file.
    const folder = await w.page(w.docs, 'Folder');
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/move', { ids: [id], target_space_id: w.docs, target_parent_id: folder }));
    const again = await send(w, { name: 'a.txt', data: 'one' }, { client_ref, copy: 'true' });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json()).toMatchObject({ unchanged: false, document: { id, parentId: folder }, version: { number: 1 } });
    // Two at once make one.
    const ref2 = randomUUID();
    const both = await Promise.all([1, 2].map(() => send(w, { name: 'b.txt', data: 'two' }, { client_ref: ref2, copy: 'true' })));
    expect(new Set(both.map((r) => r.json().document.id)).size).toBe(1);
    // Someone else's reference is their own.
    expect((await send(w, { name: 'a.txt', data: 'one' }, { client_ref, copy: 'true' }, other.headers)).json().document.id).not.toBe(id);
    expect(await files(w)).toHaveLength(3);
  });
});

describe('an earlier version of a file', () => {
  useTestDb();
  const restore = (w: DriveWorld, id: string, n: number | string, by: Headers = w.headers) => w.call(by, 'POST', `/api/v1/files/${id}/versions/${n}/restore`);
  const addVersion = async (w: DriveWorld, id: string, name: string, data: string, by: Headers = w.headers) => {
    await w.ok(await w.app.inject(uploadRequest(`/api/v1/files/${id}/versions`, by, { name, data })));
    await w.run();
  };
  const bytes = async (w: DriveWorld, versionId: string) => (await w.app.inject({ method: 'GET', url: `/api/v1/versions/${versionId}/file`, headers: w.headers })).body;

  test('comes back as the newest one, in search, under the name the file has now', async () => {
    const w = await driveWorld();
    const id = await w.upload(w.docs, 'scan.txt', null, 'First words.');
    await addVersion(w, id, 'scan.txt', 'Second words.');
    await w.ok(await w.app.inject({ method: 'PATCH', url: `/api/v1/files/${id}`, headers: w.headers, payload: { title: 'Lease.txt' } }));
    const res = await restore(w, id, 1);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ unchanged: false, version: { number: 3, fileName: 'Lease.txt', mimeType: 'text/plain', reason: 'restore' } });
    await w.run();
    const now = await w.stored(id);
    expect(now.doc.title).toBe('Lease.txt');
    expect(now.versions.map((v) => [v.number, v.status])).toEqual([[3, 'indexed'], [2, 'superseded'], [1, 'superseded']]);
    // Its own copy: nothing is shared between versions.
    expect(now.versions[0]!.objectKey).not.toBe(now.versions[2]!.objectKey);
    expect(await bytes(w, now.versions[0]!.id)).toBe('First words.');
    // The newest one again changes nothing.
    expect((await restore(w, id, 3)).json()).toMatchObject({ unchanged: true, version: { number: 3 } });
  });

  test('one Kinote cannot read comes back too', async () => {
    const w = await driveWorld();
    const id = (await send(w, { name: 'a.zip', data: 'zip one' })).json().document.id;
    await addVersion(w, id, 'a.zip', 'zip two');
    expect((await w.ok(await restore(w, id, 1))).version).toMatchObject({ number: 3, status: 'stored' });
  });

  test('waits where review is needed, takes an editor, and is refused for a file a source manages', async () => {
    const w = await driveWorld();
    const editor = await w.person({ [w.strict]: 'editor' });
    const viewer = await w.person({ [w.strict]: 'viewer' });
    const id = await w.upload(w.strict, 'a.txt', null, 'One.', editor.headers);
    await addVersion(w, id, 'a.txt', 'Two.', editor.headers);
    await w.ok(await restore(w, id, 1, editor.headers));
    await w.run();
    expect((await w.stored(id)).versions[0]).toMatchObject({ number: 3, status: 'pending_review' });
    expect((await restore(w, id, 1, viewer.headers)).statusCode).toBe(403);
    expect((await restore(w, id, 9)).json().error).toBe('version_not_found');
    expect((await restore(w, id, 'x')).json().error).toBe('version_not_found');
    await withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ placement: 'synced' }).where(eq(documents.id, id)));
    expect((await restore(w, id, 1)).json().error).toBe('managed_by_source');
  });

  test('a renamed file downloads under its new name', async () => {
    const w = await driveWorld();
    const id = await w.upload(w.docs, 'scan.txt');
    await w.ok(await w.app.inject({ method: 'PATCH', url: `/api/v1/files/${id}`, headers: w.headers, payload: { title: 'Lease.txt' } }));
    const [v] = (await w.stored(id)).versions;
    const got = await w.app.inject({ method: 'GET', url: `/api/v1/versions/${v!.id}/file`, headers: w.headers });
    expect(got.headers['content-disposition']).toContain('Lease.txt');
  });
});
