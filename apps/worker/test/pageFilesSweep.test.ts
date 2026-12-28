import { describe, expect, test } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDb, pageFiles, pages, rowsOf, withTenantTx } from '@kinote/db';
import { encodeBlocksYDoc } from '@kinote/core';
import { runPageFilesSweep } from '../src/pageFilesSweep.js';
import { bootstrapTenant, useTestDb } from '../../api/test/support/testkit.js';
import { driveWorld } from '../../api/test/support/drivekit.js';

const FILE = 'aaaaaaaa-2222-4333-8444-555555555555';
const log = { error: () => {} };

describe('listing the files of pages from before the lists were kept', () => {
  useTestDb();

  test('goes through every workspace, and a page the previous version saves is listed again', async () => {
    const w = await driveWorld();
    const other = await bootstrapTenant(w.app, { name: 'Other Co', slug: 'other-co' });
    const theirSpace = await w.ok(await w.call(other.headers, 'POST', '/api/v1/spaces', { name: 'Docs', slug: 'docs' }));
    const theirs = await w.page(theirSpace.id, 'Theirs', null, '', other.headers);
    const mine = await w.page(w.docs, 'Mine');
    const embed = encodeBlocksYDoc('x', [{ id: 'f', type: 'fileEmbed', props: { documentId: FILE, name: 'x' }, children: [] }] as never);
    // As the previous version saves a page: it knows nothing of the list.
    const save = (tenantId: string, id: string, ydocState: Buffer) =>
      withTenantTx(tenantId, (tx) => tx.update(pages).set({ ydocState, liveUpdatedAt: sql`now()`, filesListedAt: sql`now() - interval '1 hour'` }).where(eq(pages.documentId, id)));
    await save(w.tenant.id, mine, embed);
    await save(other.tenant.id, theirs, embed);

    expect(await runPageFilesSweep({ log })).toBeGreaterThanOrEqual(2);
    const files = (tenantId: string) => withTenantTx(tenantId, async (tx) => (await tx.select().from(pageFiles)).map((r) => ({ page: r.pageId, file: r.fileId })));
    expect(await files(w.tenant.id)).toEqual([{ page: mine, file: FILE }]);
    expect(await files(other.tenant.id)).toEqual([{ page: theirs, file: FILE }]);
    expect(await runPageFilesSweep({ log })).toBe(0);

    await save(w.tenant.id, mine, encodeBlocksYDoc('x', []));
    expect(await runPageFilesSweep({ log })).toBe(1);
    expect(await files(w.tenant.id)).toEqual([]);
  });

  test('the function that finds the workspaces is for the app alone', async () => {
    const [row] = rowsOf<{ acl: string }>(await getDb().execute(sql`SELECT proacl::text AS acl FROM pg_proc WHERE proname = 'tenants_with_unlisted_pages'`));
    expect(row!.acl).toContain('kinote_app');
    expect(row!.acl).not.toMatch(/[{,]=X/);
  });
});
