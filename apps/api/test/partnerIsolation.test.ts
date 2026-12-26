import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { InMemoryObjectStorage } from '@kinote/shared';
import { FakeExtractor } from '@kinote/core';
import type { PartnerAccount } from '@kinote/contracts';
import { getDb, rateLimitCounters } from '@kinote/db';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { ALL_TOOLS } from '../src/mcp/tools/index.js';
import { buildTestApp, signUpMember, useTestDb } from './support/testkit.js';
import { callTool, listToolNames } from './support/mcpkit.js';
import { uploadRequest } from './support/multipart.js';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

interface Client {
  account: PartnerAccount;
  secret: string;
  page: string;
  file: string;
  version: string;
}
/** The ids a call names: another client's, or ones that do not exist at all. */
interface Ids {
  page: string;
  file: string;
  folder: string;
  space: string;
  version: string;
}

/** Every id argument of every tool the key may use, filled from `x`; `own` is the caller's own page and file. */
const CASES: Record<string, (x: Ids, own: Client) => object[]> = {
  kinote_browse: (x) => [{ space: x.space }, { under: x.folder }, { under: x.page }],
  kinote_search: (x) => [{ query: 'price', space: x.space }, { query: 'price', space: x.space, find: 'pages' }],
  kinote_read: (x) => [
    { page_id: x.page },
    { page_id: x.file, level: 'full' },
    { page_id: x.page, level: 'info' },
    { page_id: x.page, level: 'markdown' },
    { page_id: x.page, level: 'versions' },
    { page_id: x.page, level: 'section', section_id: x.version },
  ],
  kinote_download: (x) => [{ page_id: x.page }, { page_id: x.file }, { page_id: x.file, version: 1 }],
  kinote_related: (x) => [{ page_id: x.page }, { page_id: x.file, hops: 2 }],
  kinote_ask: (x) => [{ question: 'What is the price?', space: x.space }],
  kinote_edit: (x) => [{ page_id: x.page, edits: [{ after_block_id: null, markdown: 'Hello' }] }],
  kinote_replace_page: (x) => [{ page_id: x.page, base_version: 1, markdown: 'Hello' }, { page_id: x.file, base_version: 1, markdown: 'Hello' }],
  kinote_replace: (x, own) => [
    { page_id: x.file, base_version: 1, content_text: 'changed' },
    { page_id: own.file, base_version: 1, upload_id: x.version },
  ],
  kinote_create: (x) => [{ title: 'New', under: x.folder, markdown: 'x' }, { title: 'New', under: x.space, markdown: 'x' }],
  kinote_move: (x, own) => [
    { page_id: x.page, under: own.account.folders.topics },
    { page_id: own.page, under: x.folder },
    { page_id: own.page, under: x.space },
  ],
  kinote_restore: (x) => [{ page_id: x.page }],
  kinote_delete: (x) => [{ page_id: x.page, reason: 'test' }, { page_id: x.file, reason: 'test' }, { page_id: x.page, reason: 'test', base_version: 1 }],
  kinote_review_decide: (x) => [
    { type: 'version', id: x.version, decision: 'approve' },
    { type: 'version', id: x.version, decision: 'reject', note: 'no' },
  ],
  // No id arguments: the calls below check what they show.
  kinote_review: () => [],
  kinote_review_list: () => [],
  kinote_whoami: () => [],
  kinote_changes: () => [],
};

describe("two clients with the same name: one's key and the other's content", () => {
  const storage = new InMemoryObjectStorage();
  let app: ReturnType<typeof buildTestApp>;
  let a: Client;
  let b: Client;
  useTestDb();

  const client = async (api: ReturnType<typeof partnerClient>, word: string, price: string): Promise<Client> => {
    const account: PartnerAccount = (await api.open(spa({ external_id: randomUUID(), name: 'Glow Spa' }))).json();
    const secret = account.key!.secret;
    const id = account.account_id;
    // Content as a person of that workspace adds it.
    const staff = await signUpMember(app, id, 'owner');
    const page = await app.inject({
      method: 'POST',
      url: '/api/v1/pages',
      headers: staff.headers,
      payload: { space_id: account.space.id, parent_id: account.folders.topics, title: `${word} price list`, slug: 'prices', markdown: `The ${word} price is ${price}.` },
    });
    expect(page.statusCode, page.body).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/api/v1/pages/${page.json().id}/snapshot`, headers: staff.headers })).statusCode).toBeLessThan(300);
    const file = await app.inject(
      uploadRequest('/api/v1/files', staff.headers, { name: `${word}.txt`, data: `The ${word} file price is ${price}.` }, { space_id: account.space.id })
    );
    expect(file.statusCode, file.body).toBe(201);
    await runPendingJobsForTenant(id, { storage, extractor: new FakeExtractor() });
    return { account, secret, page: page.json().id, file: file.json().document.id, version: file.json().version.id };
  };

  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL, storage });
    const api = partnerClient(app, (await makePartner()).token);
    a = await client(api, 'amethyst', '111');
    b = await client(api, 'bergamot', '999');
  });

  const idsOf = (c: Client): Ids => ({ page: c.page, file: c.file, version: c.version, folder: c.account.folders.topics, space: c.account.space.id });
  const unknownIds = (): Ids => ({ page: randomUUID(), file: randomUUID(), version: randomUUID(), folder: randomUUID(), space: randomUUID() });
  /** The 8-character form tools show and take. */
  const short = (x: Ids): Ids => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.slice(0, 8)])) as unknown as Ids;
  /** A refusal with the ids that were sent taken out. */
  const blank = (text: string, x: Ids) => Object.values(x).reduce((t, id) => t.replaceAll(id, '<id>'), text);
  const everythingOf = (c: Client) => [c.account.account_id, c.page, c.file, c.version, c.account.space.id, ...Object.values(c.account.folders)].flatMap((id) => [id, id.slice(0, 8)]);

  it('has a case for every tool the key can use, and the rest are refused', async () => {
    const usable = await listToolNames(app, a.secret);
    expect(Object.keys(CASES).sort()).toEqual(usable);
    for (const tool of ALL_TOOLS.filter((t) => !usable.includes(t.name))) {
      expect((await callTool(app, a.secret, tool.name, {})).isError, tool.name).toBe(true);
    }
  });

  it("naming the other client's ids is refused exactly as naming ids that do not exist", async () => {
    // The same calls with its own ids work, so a refusal below is about whose they are.
    expect((await callTool(app, a.secret, 'kinote_read', { page_id: a.page, level: 'full' })).text).toMatch(/amethyst/);
    expect((await callTool(app, a.secret, 'kinote_browse', { under: a.account.folders.topics })).isError).toBe(false);
    let checked = 0;
    for (const [tool, make] of Object.entries(CASES)) {
      // More calls than a key may make in a minute: past the limit every answer is the same and proves nothing.
      await getDb().delete(rateLimitCounters);
      const [theirs, nobodys] = [idsOf(b), unknownIds()];
      for (const [x, y] of [[theirs, nobodys], [short(theirs), short(nobodys)]] as const) {
        const [calls, sameWithUnknown] = [make(x, a), make(y, a)];
        for (let i = 0; i < calls.length; i++) {
          const label = `${tool} ${JSON.stringify(calls[i])}`;
          const res = await callTool(app, a.secret, tool, calls[i]!);
          const unknown = await callTool(app, a.secret, tool, sameWithUnknown[i]!);
          expect(res.isError, `${label}: ${res.text}`).toBe(true);
          expect(res.text + unknown.text, label).not.toMatch(/Too many/);
          expect(blank(res.text, x), label).toBe(blank(unknown.text, y));
          expect(res.text, label).not.toMatch(/bergamot|999/);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
    // And nothing of the other client changed.
    const page = await callTool(app, b.secret, 'kinote_read', { page_id: b.page, level: 'full' });
    expect(page.text).toMatch(/The bergamot price is 999/);
    expect((await callTool(app, b.secret, 'kinote_read', { page_id: b.file, level: 'full' })).text).toMatch(/bergamot file price is 999/);
  });

  it('nothing it can ask for shows anything of the other client', async () => {
    const seen: string[] = [];
    for (const [tool, args] of [
      ['kinote_browse', {}],
      ['kinote_browse', { depth: 4 }],
      ['kinote_browse', { archived: true }],
      ['kinote_browse', { archived: true, under: b.page }],
      ['kinote_search', { query: 'bergamot price' }],
      ['kinote_search', { query: 'bergamot price list', find: 'pages' }],
      ['kinote_search', { query: 'price', space: 'Glow Spa', limit: 10 }],
      ['kinote_related', { entity: 'bergamot' }],
      ['kinote_ask', { question: 'What is the bergamot price?' }],
      ['kinote_whoami', {}],
      ['kinote_changes', { cursor: null }],
      ['kinote_changes', { cursor: null, limit: 200 }],
      ['kinote_review', {}],
      ['kinote_review_list', {}],
    ] as const) {
      const { text } = await callTool(app, a.secret, tool, args);
      seen.push(text);
      // The question itself may be quoted back; anything else of the other client may not.
      const answer = text.replaceAll(/"bergamot[^"]*"/g, '');
      expect(answer, tool).not.toMatch(/999|bergamot/);
      for (const id of everythingOf(b)) expect(answer, tool).not.toContain(id);
    }
    expect(seen.join('\n')).toMatch(/amethyst/);
  });
});
