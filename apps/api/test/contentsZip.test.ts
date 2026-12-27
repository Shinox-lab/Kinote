import { describe, test, expect, vi, afterEach } from 'vitest';
import yauzl from 'yauzl';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import { documents, pages, versions, withTenantTx } from '@kinote/db';
import { getCollabTokenSecret } from '@kinote/shared';
import { useTestDb, bootstrapTenant } from './support/testkit.js';
import { uploadRequest } from './support/multipart.js';
import { downloadZip } from '../src/routes/contentsZip.js';
import { driveWorld, type DriveWorld, type Headers } from './support/drivekit.js';

async function unzip(bytes: Buffer): Promise<Record<string, string>> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (err, z) => (err ? reject(err) : resolve(z!))));
  const out: Record<string, string> = {};
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName.endsWith('/')) {
        out[entry.fileName] = '';
        return zip.readEntry();
      }
      zip.openReadStream(entry, (err, stream) => {
        if (err) return reject(err);
        const chunks: Buffer[] = [];
        stream!.on('data', (c: Buffer) => chunks.push(c));
        stream!.on('end', () => {
          out[entry.fileName] = Buffer.concat(chunks).toString('utf8');
          zip.readEntry();
        });
      });
    });
    zip.on('end', () => resolve());
    zip.on('error', reject);
    zip.readEntry();
  });
  return out;
}
const link = async (w: DriveWorld, ids: string[], by: Headers = w.headers) => w.ok(await w.call(by, 'POST', '/api/v1/contents/zip', { ids })) as Promise<{ url: string; name: string; files: number; bytes: number }>;
const fetchZip = async (w: DriveWorld, url: string) => {
  const res = await w.app.inject({ method: 'GET', url });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return { headers: res.headers, entries: await unzip(res.rawPayload) };
};

describe('downloading a folder', () => {
  useTestDb();
  afterEach(() => void vi.useRealTimers());

  test('keeps folders, writes pages as Markdown, and sends files as they are', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.docs, 'Contracts');
    const sub = await w.page(w.docs, '2025', folder, 'Notes about 2025.');
    await w.page(w.docs, 'Empty', folder);
    await w.upload(w.docs, 'Lease.txt', sub, 'The lease.');
    await w.upload(w.docs, 'Plan.txt', folder, 'The plan.');
    const got = await link(w, [folder, sub]);
    expect(got).toMatchObject({ name: 'Contracts.zip', files: 3, bytes: 19 });
    const { headers, entries } = await fetchZip(w, got.url);
    expect(headers).toMatchObject({ 'content-type': 'application/zip', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    expect(headers['content-disposition']).toBe("attachment; filename*=UTF-8''Contracts.zip");
    expect(Object.keys(entries).sort()).toEqual(['Contracts/2025.md', 'Contracts/2025/Lease.txt', 'Contracts/Empty/', 'Contracts/Plan.txt']);
    expect(entries['Contracts/2025.md']).toBe('# 2025\n\nNotes about 2025.\n');
    expect(entries['Contracts/2025/Lease.txt']).toBe('The lease.');
  });

  test('several items come under the name of where they are; equal and unsafe names are made to work anywhere', async () => {
    const w = await driveWorld();
    const ids = [
      await w.upload(w.docs, 'menu.txt', null, 'one'),
      await w.upload(w.docs, 'x.txt', null, 'two'),
      await w.page(w.docs, 'a/b: c?', null, 'Odd.'),
      await w.page(w.docs, 'README', null, 'A page.'),
      (await w.ok(await w.app.inject(uploadRequest('/api/v1/files', w.headers, { name: 'README', data: 'a file' }, { space_id: w.docs })))).document.id,
    ];
    await withTenantTx(w.tenant.id, (tx) => tx.update(documents).set({ title: 'MENU.txt' }).where(eq(documents.id, ids[1]!)));
    await w.upload(w.docs, 'in.txt', ids[3]!, 'inside');
    const got = await link(w, ids);
    expect(got.name).toBe('Docs.zip');
    const names = Object.keys((await fetchZip(w, got.url)).entries).sort();
    expect(names).toHaveLength(6);
    // Nobody's disk tells names apart by case, and a file and a folder cannot share one.
    const tops = names.map((n) => n.toLowerCase());
    expect(new Set(tops).size).toBe(6);
    expect(names).toEqual(expect.arrayContaining(['a b c.md', 'README.md', 'README/in.txt', 'README (2)']));
    expect(names.filter((n) => /^menu( \(2\))?\.txt$/i.test(n))).toHaveLength(2);
  });

  test('a viewer gets only what is published, and is told what is not included', async () => {
    const w = await driveWorld();
    const editor = await w.person({ [w.docs]: 'editor' });
    const viewer = await w.person({ [w.docs]: 'viewer' });
    const folder = await w.page(w.docs, 'Folder');
    const page = await w.page(w.docs, 'Page', folder, 'Published words.');
    const fresh = await w.page(w.docs, 'Fresh', folder);
    const file = await w.upload(w.docs, 'a.txt', folder, 'published');
    const waiting = await w.upload(w.docs, 'b.txt', folder, 'not yet');
    await withTenantTx(w.tenant.id, async (tx) => {
      await tx.update(documents).set({ publishedVersionId: null, indexedVersionId: null }).where(eq(documents.id, waiting));
      const [p] = await tx.select().from(pages).where(eq(pages.documentId, fresh));
      await tx.update(pages).set({ hasText: true, liveChangedSinceSnapshot: true, ydocState: p!.ydocState }).where(eq(pages.documentId, fresh));
    });
    await w.ok(await w.app.inject(uploadRequest(`/api/v1/files/${file}/versions`, editor.headers, { name: 'a.txt', data: 'newer' })));
    void page;
    const got = await link(w, [folder], viewer.headers);
    const { entries } = await fetchZip(w, got.url);
    expect(entries['Folder/Page.md']).toBe('# Page\n\nPublished words.\n');
    expect(entries['Folder/a.txt']).toBe('published');
    expect(entries['Folder/b.txt']).toBeUndefined();
    expect(entries['Folder/Fresh.md']).toBeUndefined();
    expect(entries['Not included.txt']).toContain('Folder/b.txt');
    expect(entries['Not included.txt']).toContain('Folder/Fresh');
    expect(got.files).toBe(2);
    // An editor gets the newest.
    expect((await fetchZip(w, (await link(w, [folder], editor.headers)).url)).entries['Folder/a.txt']).toBe('newer');
  });

  test('what is in Trash, and a file whose bytes are gone, stay out', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.docs, 'Folder');
    const gone = await w.upload(w.docs, 'gone.txt', folder);
    const deleted = await w.upload(w.docs, 'deleted.txt', folder);
    await w.upload(w.docs, 'kept.txt', folder, 'kept');
    await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/trash', { ids: [deleted] }));
    await w.storage.delete(w.tenant.id, (await w.stored(gone)).versions[0]!.objectKey!);
    const { entries } = await fetchZip(w, (await link(w, [folder])).url);
    expect(Object.keys(entries).sort()).toEqual(['Folder/kept.txt', 'Not included.txt']);
    expect(entries['Not included.txt']).toContain('Folder/gone.txt');
  });

  test('too many files or too many bytes is said before anything is sent', async () => {
    const w = await driveWorld();
    const folder = await w.page(w.docs, 'Folder');
    const file = await w.upload(w.docs, 'a.txt', folder);
    const before = await w.stored(file);
    await withTenantTx(w.tenant.id, (tx) => tx.update(versions).set({ sizeBytes: 1024 ** 3 + 1 }).where(eq(versions.id, before.versions[0]!.id)));
    const big = await w.call(w.headers, 'POST', '/api/v1/contents/zip', { ids: [folder] });
    expect(big.json()).toMatchObject({ error: 'limit_reached', message: expect.stringContaining('1 GB') });
    await withTenantTx(w.tenant.id, async (tx) => {
      await tx.update(versions).set({ sizeBytes: 5 }).where(eq(versions.id, before.versions[0]!.id));
      const rows = Array.from({ length: 500 }, (_, i) => ({ ...before.doc, id: randomUUID(), title: `f${i}.txt`, clientRef: null }));
      await tx.insert(documents).values(rows);
    });
    const many = await w.call(w.headers, 'POST', '/api/v1/contents/zip', { ids: [folder] });
    expect(many.statusCode).toBe(409);
    expect(many.json()).toMatchObject({ error: 'limit_reached', message: expect.stringContaining('500 files') });
  });

  test('the link is one person’s, for a minute, and only while they may see it', async () => {
    const w = await driveWorld();
    const p = await w.person({ [w.docs]: 'viewer' });
    const stranger = await w.person({});
    const file = await w.upload(w.docs, 'a.txt', null, 'words');
    const { url } = await link(w, [file], p.headers);
    expect((await fetchZip(w, url)).entries).toEqual({ 'a.txt': 'words' });
    expect((await w.app.inject({ method: 'GET', url: `${url.slice(0, -3)}abc` })).statusCode).toBe(404);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    expect((await w.app.inject({ method: 'GET', url })).statusCode).toBe(404);
    vi.useRealTimers();
    const again = await link(w, [file], p.headers);
    const removed = await w.app.inject({ method: 'DELETE', url: `/api/v1/spaces/${w.docs}/grants/user/${p.userId}`, headers: w.headers });
    expect(removed.statusCode, removed.body).toBeLessThan(300);
    expect((await w.app.inject({ method: 'GET', url: again.url })).statusCode).toBe(404);
    expect((await w.call(stranger.headers, 'POST', '/api/v1/contents/zip', { ids: [file] })).statusCode).toBe(404);
    const other = await bootstrapTenant(w.app, { name: 'Other', slug: 'other' });
    expect((await w.call(other.headers, 'POST', '/api/v1/contents/zip', { ids: [file] })).statusCode).toBe(404);
  });

  test('a download given up half way lets go of the file it was reading', async () => {
    const w = await driveWorld();
    const file = await w.upload(w.docs, 'a.txt', null, 'words');
    const { url } = await link(w, [file]);
    const source = new Readable({ read() {} });
    source.push('some of it');
    const storage = Object.assign(Object.create(w.storage), { getStream: async () => ({ stream: source, mimeType: 'text/plain', sizeBytes: 100 }) });
    const failures: unknown[] = [];
    const { stream } = await downloadZip(url.split('/').pop()!, getCollabTokenSecret(), storage, (err) => failures.push(err));
    stream.resume();
    await vi.waitFor(() => expect(source.listenerCount('end')).toBeGreaterThan(0));
    stream.destroy();
    await vi.waitFor(() => expect(source.destroyed).toBe(true));
    expect(failures).toEqual([]);
  });

  test('two hundred items fit in a link', async () => {
    const w = await driveWorld();
    const file = await w.upload(w.docs, 'a.txt', null, 'words');
    const { doc } = await w.stored(file);
    const ids = Array.from({ length: 200 }, () => randomUUID());
    await withTenantTx(w.tenant.id, (tx) => tx.insert(documents).values(ids.map((id, i) => ({ ...doc, id, title: `f${i}.txt`, clientRef: null }))));
    const { url, files } = await link(w, ids);
    expect(files).toBe(200);
    expect(Object.keys((await fetchZip(w, url)).entries)).toHaveLength(200);
  });
});
