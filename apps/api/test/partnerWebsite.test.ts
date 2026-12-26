// A partner account's Website space and its seven fixed folder pages.
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { documents, spaceGrants, spaces, withTenantTx } from '@kinote/db';
import type { PartnerAccount } from '@kinote/contracts';
import { runPendingJobsForTenant } from '../../worker/src/runner.js';
import { buildTestApp, signUpMember, useTestDb } from './support/testkit.js';
import { callTool, callToolFull } from './support/mcpkit.js';
import type { CollabClient } from '@kinote/shared';
import { makePartner, partnerClient, PUBLIC_URL, spa } from './support/partnerkit.js';

/** Live editing that must not be reached: a refused rename never gets that far. */
const noCollab = new Proxy({} as CollabClient, { get: () => () => Promise.reject(new Error('live editing was called')) });

describe("a partner account's Website space", () => {
  let app: ReturnType<typeof buildTestApp>;
  let api: ReturnType<typeof partnerClient>;
  useTestDb();
  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL, collab: noCollab });
    api = partnerClient(app, (await makePartner()).token);
  });
  const opened = async (over: Parameters<typeof spa>[0] = {}): Promise<PartnerAccount> => {
    const res = await api.open(spa(over));
    expect(res.statusCode, res.body).toBe(201);
    return res.json();
  };

  it('the Website folder is in its own space, which the key edits like the rest', async () => {
    const a = await opened();
    expect(a.website_space).toEqual({ id: expect.any(String), name: 'Website' });
    expect(a.website_space.id).not.toBe(a.space.id);
    await withTenantTx(a.account_id, async (tx) => {
      const spaceOf = Object.fromEntries((await tx.select().from(documents)).map((d) => [d.id, d.spaceId]));
      expect(spaceOf[a.folders.website]).toBe(a.website_space.id);
      expect(spaceOf[a.folders.topics]).toBe(a.space.id);
      const [space] = await tx.select().from(spaces).where(eq(spaces.id, a.website_space.id));
      expect([space!.reviewRequired, space!.quietSeconds]).toEqual([false, 20]);
      expect((await tx.select().from(spaceGrants)).map((g) => `${g.spaceId} ${g.role}`).sort()).toEqual(
        [`${a.space.id} editor`, `${a.website_space.id} editor`].sort()
      );
    });
  });

  it('a search that names no space finds both, and one can be asked for', async () => {
    const a = await opened();
    const key = a.key!.secret;
    for (const [under, title] of [[a.folders.website, 'Home page'], [a.folders.topics, 'Parking']] as const) {
      const made = await callToolFull(app, key, 'kinote_create', { title, under, markdown: `Free parking, says ${title}.` });
      expect(made.isError, made.text).toBe(false);
    }
    await runPendingJobsForTenant(a.account_id);
    const both = (await callTool(app, key, 'kinote_search', { query: 'parking' })).text;
    expect(both).toContain('says Home page');
    expect(both).toContain('says Parking');
    const site = (await callTool(app, key, 'kinote_search', { query: 'parking', space: a.website_space.id })).text;
    expect(site).toContain('says Home page');
    expect(site).not.toContain('says Parking');
  });

  it.each(['Website', 'website', 'Inbox'])('a client called %s keeps the name', async (name) => {
    const a = await opened({ name });
    expect(a.space.name).toBe(name);
    expect(a.website_space.name.toLowerCase()).not.toBe(name.toLowerCase());
  });

  it('nobody signed in can rename, move or delete the seven folders; other pages are free', async () => {
    const a = await opened();
    const staff = await signUpMember(app, a.account_id, 'owner');
    const send = (method: 'POST' | 'PATCH', url: string, payload?: object) => app.inject({ method, url: `/api/v1/pages${url}`, headers: staff.headers, ...(payload ? { payload } : {}) });
    for (const [key, id] of Object.entries(a.folders)) {
      const tries = [
        await send('PATCH', `/${id}`, { title: 'Mine now' }),
        await send('POST', `/${id}/move`, { target_space_id: a.space.id, target_parent_id: null, position: 'z' }),
        await send('POST', `/${id}/archive`),
      ];
      expect(tries.map((r) => [r.statusCode, r.json().error]), key).toEqual([[409, 'folder_fixed'], [409, 'folder_fixed'], [409, 'folder_fixed']]);
    }
    const own = (await send('POST', '', { space_id: a.space.id, parent_id: a.folders.files, title: 'Mine', slug: 'mine' })).json().id;
    expect((await send('POST', `/${own}/move`, { target_space_id: a.space.id, target_parent_id: a.folders.policies, position: 'z' })).statusCode).toBe(200);
    expect((await send('POST', `/${own}/archive`)).statusCode).toBe(200);
  });

  it('says which pages are fixed, so the screen can leave those actions out', async () => {
    const a = await opened();
    const staff = await signUpMember(app, a.account_id, 'owner');
    const page = async (id: string) => (await app.inject({ url: `/api/v1/pages/${id}?meta=1`, headers: staff.headers })).json();
    expect((await page(a.folders.policies)).fixed).toBe(true);
    const own = (await app.inject({ method: 'POST', url: '/api/v1/pages', headers: staff.headers, payload: { space_id: a.space.id, title: 'Mine', slug: 'mine' } })).json().id;
    expect((await page(own)).fixed).toBe(false);
  });
});
