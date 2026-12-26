// A partner account's Internal space: the client's people write there, and the partner's key finds nothing of it.
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { partnerAccounts, spaceGrants, spaces, withTenantTx, getDb } from '@kinote/db';
import type { PartnerAccount, SpaceResponse } from '@kinote/contracts';
import { FakeExtractor } from '@kinote/core';
import { InMemoryObjectStorage } from '@kinote/shared';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { bootstrapTenant, buildTestApp, useTestDb } from './support/testkit.js';
import { callToolFull, publishPage } from './support/mcpkit.js';
import { uploadRequest } from './support/multipart.js';
import { makePartner, partnerClient, PUBLIC_URL, signInPerson, spa } from './support/partnerkit.js';

const ID = spa().external_id;

describe("a partner account's Internal space", () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  let a: PartnerAccount;
  let storage: InMemoryObjectStorage;
  useTestDb();
  beforeEach(async () => {
    storage = new InMemoryObjectStorage();
    app = buildTestApp({ publicUrl: PUBLIC_URL, storage });
    api = partnerClient(app, (await makePartner()).token);
    a = (await api.open(spa())).json();
  });
  type Person = Awaited<ReturnType<typeof signInPerson>>;
  const spacesOf = async (p: { headers: Record<string, string> }): Promise<SpaceResponse[]> => (await app.inject({ url: '/api/v1/spaces', headers: p.headers })).json();
  const internalOf = async (p: Person) => (await spacesOf(p)).find((s) => s.internal)!;
  const write = (p: Person, spaceId: string, title: string, markdown: string) => publishPage(app, p.headers, spaceId, title, markdown);
  /** What the person's own search finds: proof that a page is indexed, so the key not finding it means something. */
  const search = async (p: Person, query: string) => (await app.inject({ method: 'POST', url: '/api/v1/search', headers: p.headers, payload: { query } })).body;
  const move = (p: Person, id: string, target_space_id: string) =>
    app.inject({ method: 'POST', url: `/api/v1/pages/${id}/move`, headers: p.headers, payload: { target_space_id, target_parent_id: null, position: 'z' } });
  const tool = (name: string, args: object = {}) => callToolFull(app, a.key!.secret, name, args as Record<string, unknown>);

  it('is made with the account, saves as fast as the others, and no key has a role in it', async () => {
    const [row] = await getDb().select().from(partnerAccounts);
    await withTenantTx(a.account_id, async (tx) => {
      const [space] = await tx.select().from(spaces).where(eq(spaces.id, row!.internalSpaceId));
      expect([space!.name, space!.kind, space!.reviewRequired, space!.quietSeconds]).toEqual(['Internal', 'normal', false, 20]);
      expect(await tx.select().from(spaceGrants).where(eq(spaceGrants.spaceId, row!.internalSpaceId))).toEqual([]);
    });
    // The partner's program has no use for its id, so it is not told.
    expect(JSON.stringify((await api.read(ID)).json())).not.toContain(row!.internalSpaceId);
  });

  it("the client's people write and upload there, and are told which space it is", async () => {
    const p = await signInPerson(app, api, ID);
    const list = await spacesOf(p);
    expect(list.map((s) => [s.name, s.myRole, s.internal ?? false]).sort()).toEqual([['Internal', 'editor', true], ['Test Spa', 'editor', false], ['Website', 'viewer', false]]);
    const internal = await internalOf(p);
    await write(p, internal.id, 'Supplier prices', 'Oil costs 12 a bottle.');
    const file = await app.inject(uploadRequest('/api/v1/files', p.headers, { name: 'rota.txt', data: 'Mei on Monday' }, { space_id: internal.id }));
    expect(file.statusCode, file.body).toBe(201);
    expect((await app.inject({ url: `/api/v1/spaces/${internal.id}`, headers: p.headers })).json().internal).toBe(true);
    // Everyone else's spaces say nothing about it.
    const { owner, tenant } = await bootstrapTenant(app, { name: 'Other', slug: 'other-co' });
    expect((await spacesOf({ headers: { authorization: `Bearer ${owner.token}`, 'x-tenant-id': tenant.id } })).some((s) => 'internal' in s)).toBe(false);
  });

  it('nothing in it reaches the key: no tool lists, finds, reads or changes it', async () => {
    const p = await signInPerson(app, api, ID);
    const start = (await tool('kinote_changes')).structured as { next_cursor: string };
    const internal = await internalOf(p);
    const secret = await write(p, internal.id, 'Supplier prices', 'Oil costs 12 a bottle.\n\nSee also the zebrawood shelf.');
    const file = (await app.inject(uploadRequest('/api/v1/files', p.headers, { name: 'zebrawood-rota.txt', data: 'zebrawood Mei on Monday' }, { space_id: internal.id }))).json();
    const open = await write(p, a.space.id, 'Zebrawood', 'The zebrawood room is open.');
    await runPendingJobsForTenant(a.account_id, { storage, extractor: new FakeExtractor() });

    const leaks = (text: string) => /Supplier|Oil costs|rota|Mei on|Internal/.test(text);
    for (const [name, args] of [
      ['kinote_whoami', {}], ['kinote_browse', { depth: 4 }],
      ['kinote_search', { query: 'zebrawood' }], ['kinote_search', { query: 'zebrawood', find: 'pages' }], ['kinote_search', { query: 'supplier prices oil' }],
      ['kinote_related', { page_id: open }],
    ] as const) {
      const r = await tool(name, args);
      expect(r.isError, `${name} ${r.text}`).toBe(false);
      expect(leaks(r.text + JSON.stringify(r.structured ?? {})), `${name} ${r.text}`).toBe(false);
    }
    // The search does work: the key finds the page it may read, and the person finds what is in Internal too.
    expect((await tool('kinote_search', { query: 'zebrawood' })).text).toContain('room is open');
    expect(await search(p, 'zebrawood')).toContain('Supplier prices');
    expect(await search(p, 'zebrawood')).toContain('zebrawood-rota');

    const changes = (await tool('kinote_changes', { cursor: start.next_cursor })).structured as { changes: Array<{ page_id: string }> };
    expect(new Set(changes.changes.map((c) => c.page_id))).toEqual(new Set([open]));

    for (const [name, args] of [
      ['kinote_search', { query: 'oil', space: internal.id }], ['kinote_search', { query: 'oil', space: 'Internal' }], ['kinote_browse', { under: secret }],
      ['kinote_read', { page_id: secret }], ['kinote_read', { page_id: file.id }], ['kinote_download', { page_id: file.id }], ['kinote_related', { page_id: secret }],
      ['kinote_edit', { page_id: secret, edits: [{ find: 'Oil', replace: 'Wax' }] }],
      ['kinote_create', { title: 'Planted', under: secret, markdown: 'x' }], ['kinote_create', { title: 'Planted', under: internal.id, markdown: 'x' }],
      ['kinote_move', { page_id: open, under: secret }], ['kinote_delete', { page_id: secret, reason: 'tidy' }],
    ] as const) {
      const r = await tool(name, args);
      expect(r.isError, `${name} ${JSON.stringify(args)} ${r.text}`).toBe(true);
      expect(/Supplier|Oil costs|rota|Mei on/.test(r.text), `${name} ${r.text}`).toBe(false);
    }
  });

  it('a page moved in is deleted to the key, without its title; moved out, it is new', async () => {
    const p = await signInPerson(app, api, ID);
    const internal = await internalOf(p);
    const id = await write(p, a.space.id, 'Discount rules', 'Ten percent on Mondays.');
    await runPendingJobsForTenant(a.account_id, { storage, extractor: new FakeExtractor() });
    const next = async (cursor?: string) => (await tool('kinote_changes', cursor ? { cursor } : {})).structured as { next_cursor: string; changes: Array<{ page_id: string; type: string; title: string | null; state: string }> };
    const before = await next();
    expect((await tool('kinote_search', { query: 'ten percent on mondays' })).text).toContain('Ten percent');

    expect((await move(p, id, internal.id)).statusCode).toBe(200);
    await runPendingJobsForTenant(a.account_id, { storage, extractor: new FakeExtractor() });
    const gone = await next(before.next_cursor);
    expect(gone.changes.map((c) => [c.page_id, c.type, c.title, c.state])).toEqual([[id, 'deleted', null, 'deleted']]);
    expect((await tool('kinote_read', { page_id: id })).isError).toBe(true);
    expect((await tool('kinote_search', { query: 'ten percent on mondays' })).text).not.toContain('Ten percent');
    expect(await search(p, 'ten percent on mondays')).toContain('Discount rules');

    expect((await move(p, id, a.space.id)).statusCode).toBe(200);
    const back = await next(gone.next_cursor);
    expect(back.changes.map((c) => [c.page_id, c.type, c.title])).toEqual([[id, 'created', 'Discount rules']]);
  });

  it('a person taken out loses it, and has it again when let back in', async () => {
    const p = await signInPerson(app, api, ID);
    const { id } = await internalOf(p);
    await api.remove(ID, 'p-1');
    await withTenantTx(a.account_id, async (tx) => expect(await tx.select().from(spaceGrants).where(eq(spaceGrants.spaceId, id))).toEqual([]));
    expect((await internalOf(await signInPerson(app, api, ID))).id).toBe(id);
  });

  it.each(['Internal', 'internal'])('a client called %s keeps the name', async (name) => {
    const externalId = '7c1f8c1e-5a77-4d0e-9a39-2f4a6c0b1d2e';
    const res = await api.open(spa({ external_id: externalId, name }));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().space.name).toBe(name);
    expect((await internalOf(await signInPerson(app, api, externalId))).name).toBe('Internal pages');
  });
});
