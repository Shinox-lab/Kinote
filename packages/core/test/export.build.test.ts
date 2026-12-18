import { describe, test, expect } from 'vitest';
import path from 'node:path';
import yauzl from 'yauzl';
import { parse as parseYaml } from 'yaml';
import { and, eq } from 'drizzle-orm';
import { documents, versions, withTenantTx } from '@kinote/db';
import { InMemoryObjectStorage } from '@kinote/shared';
import { ExportManifestSchema } from '@kinote/contracts';
import { buildTestApp, useTestDb } from '../../../apps/api/test/support/testkit.js';
import { buildExport } from '../src/export/buildExport.js';
import { exportWorld, PNG_BYTES } from './support/exportWorld.js';

/** Every entry of a zip, by path. */
async function unzip(bytes: Uint8Array): Promise<Map<string, Buffer>> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(Buffer.from(bytes), { lazyEntries: true }, (err, z) => (err ? reject(err) : resolve(z!)))
  );
  const out = new Map<string, Buffer>();
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      zip.openReadStream(entry, (err, stream) => {
        if (err) return reject(err);
        const chunks: Buffer[] = [];
        stream!.on('data', (c: Buffer) => chunks.push(c));
        stream!.on('end', () => {
          out.set(entry.fileName, Buffer.concat(chunks));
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

/** The workspace export zip: what other tools open, and what our importer reads. */
describe('buildExport', () => {
  const storage = new InMemoryObjectStorage();
  const app = buildTestApp({ storage });
  useTestDb();

  async function run(prepare?: (w: Awaited<ReturnType<typeof exportWorld>>) => Promise<void>) {
    const w = await exportWorld(app);
    await prepare?.(w);
    const progress: Array<[number, number]> = [];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const result = await buildExport({
      tenantId: w.tenant.id,
      exportId: '0e000000-0000-4000-8000-000000000001',
      adminUserId: w.owner.userId,
      storage,
      renderDrawingSvg: async () => svg,
      onProgress: async (done, total) => void progress.push([done, total]),
      now: new Date('2026-12-18T10:00:00Z'),
    });
    const { bytes } = await storage.get(w.tenant.id, result.objectKey);
    expect(result.sizeBytes).toBe(bytes.byteLength);
    const entries = await unzip(bytes);
    const root = 'acme-co-export-2026-12-18/';
    const file = (p: string) => entries.get(root + p);
    return { w, result, entries, root, file, progress };
  }

  test('every manifest document path exists in the zip, and the manifest parses', async () => {
    const { result, file } = await run();
    const manifest = ExportManifestSchema.parse(JSON.parse(file('manifest.json')!.toString('utf8')));
    expect(manifest).toEqual(result.manifest);
    for (const d of manifest.documents) expect(file(d.path), d.path).toBeDefined();
    expect(file('README.md')!.toString('utf8')).toContain('Obsidian');
  });

  test('every relative .md link resolves to a zip entry', async () => {
    const { entries, root } = await run();
    let links = 0;
    for (const [name, data] of entries) {
      if (!name.endsWith('.md')) continue;
      for (const m of data.toString('utf8').matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!;
        if (/^[a-z]+:/i.test(target)) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), decodeURIComponent(target)));
        expect(entries.has(resolved), `${name} → ${target}`).toBe(true);
        expect(resolved.startsWith(root)).toBe(true);
        links++;
      }
    }
    expect(links).toBeGreaterThanOrEqual(4);
  });

  test('front matter parses as YAML and has kinote_id, and row pages carry their fields', async () => {
    const { w, file } = await run();
    const fm = (p: string) => parseYaml(file(p)!.toString('utf8').split('---\n')[1]!);
    expect(fm('Eng/Onboarding.md')).toMatchObject({ title: 'Onboarding', kinote_id: w.onboarding, author: expect.any(String) });
    expect(fm('Eng/Customers/Acme Ltd.md')).toMatchObject({ Stage: 'Signed', Seats: 12 });
  });

  test('the archived target is plain text and in unresolved_links', async () => {
    const { w, result, file } = await run();
    expect(result.manifest.unresolved_links).toContainEqual(expect.objectContaining({ from_id: w.onboarding, target_id: w.archived }));
    expect(file('Eng/Onboarding.md')!.toString('utf8')).not.toContain(w.archived.slice(0, 8) + '](');
  });

  test('cross-space and drawing links are written', async () => {
    const { file } = await run();
    expect(file('Eng/Onboarding/Laptop setup.md')!.toString('utf8')).toContain('](../../Sales/Pricing.md)');
    const flow = file('Eng/Flow.md')!.toString('utf8');
    expect(flow).toContain('[Laptop setup](Onboarding/Laptop%20setup.md)');
    expect(flow).toContain('![Signup flow](Flow/Signup%20flow.svg)');
    expect(JSON.parse(file('Eng/Flow/Signup flow.excalidraw')!.toString('utf8'))).toMatchObject({ type: 'excalidraw', elements: [expect.objectContaining({ id: 'r1' })] });
    expect(file('Eng/Flow/Signup flow.svg')!.toString('utf8')).toContain('<svg');
  });

  test('collection csv has a header and two rows', async () => {
    const { file } = await run();
    const csv = file('Eng/Customers.csv')!.toString('utf8').trimEnd().split('\r\n');
    expect(csv[0]).toBe('Title,Path,Stage,Seats,Account');
    expect(csv.slice(1).sort()).toEqual(['Acme Ltd,Eng/Customers/Acme Ltd.md,Signed,12,Pricing', 'Globex,Eng/Customers/Globex.md,Lead,,']);
  });

  test('the png bytes equal the upload', async () => {
    const { file } = await run();
    expect(new Uint8Array(file('Eng/Onboarding/shot.png')!)).toEqual(PNG_BYTES);
  });

  test('comments.json lists the thread', async () => {
    const { w, file } = await run();
    const threads = JSON.parse(file('Eng/comments.json')!.toString('utf8'));
    expect(threads).toEqual([expect.objectContaining({ page_id: w.onboarding, page_path: 'Eng/Onboarding.md', quote: 'Start here', resolved: false, comments: [expect.objectContaining({ text: 'Looks good' })] })]);
  });

  test('a missing file object yields a warning and the export still finishes', async () => {
    const { w, result, file } = await run(async (w) => {
      const [doc] = await withTenantTx(w.tenant.id, (tx) => tx.select({ v: documents.latestVersionId }).from(documents).where(and(eq(documents.tenantId, w.tenant.id), eq(documents.id, w.png))));
      const [v] = await withTenantTx(w.tenant.id, (tx) => tx.select({ key: versions.objectKey }).from(versions).where(eq(versions.id, doc!.v!)));
      await storage.delete(w.tenant.id, v!.key!);
    });
    expect(file('Eng/Onboarding/shot.png')).toBeUndefined();
    expect(result.manifest.warnings).toContainEqual(expect.objectContaining({ document_id: w.png }));
    expect(result.manifest.documents.some((d) => d.id === w.png)).toBe(false);
  });

  test('a storage error other than not-found fails the build instead of dropping the file', async () => {
    const w = await exportWorld(app);
    const flaky = new (class extends InMemoryObjectStorage {
      override async getStream(): Promise<never> {
        throw new Error('SlowDown: please reduce your request rate');
      }
      override put = storage.put.bind(storage);
    })();
    await expect(
      buildExport({
        tenantId: w.tenant.id,
        exportId: '0e000000-0000-4000-8000-000000000002',
        adminUserId: w.owner.userId,
        storage: flaky,
        renderDrawingSvg: async () => null,
        onProgress: async () => undefined,
        now: new Date(),
      })
    ).rejects.toThrow(/SlowDown/);
  });

  test('collection csv writes page fields as titles', async () => {
    const { file } = await run();
    const csv = file('Eng/Customers.csv')!.toString('utf8');
    expect(csv).toContain('Acme Ltd,Eng/Customers/Acme Ltd.md,Signed,12,Pricing');
    expect(csv).not.toContain('](');
  });

  test('onProgress ends at total', async () => {
    const { result, progress } = await run();
    const last = progress.at(-1)!;
    expect(last[0]).toBe(last[1]);
    expect(last[1]).toBe(result.manifest.documents.length);
  });
});
