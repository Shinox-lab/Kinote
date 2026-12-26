// Live editing in a partner account: the seven folders keep their titles, and people of a suspended account are out.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { eq } from 'drizzle-orm';
import { documents, getDb, partnerAccounts, withTenantTx } from '@kinote/db';
import type { PartnerAccount } from '@kinote/contracts';
import { documentName, getCollabTokenSecret, signCollabToken } from '@kinote/shared';
import { openDirectSession, type CollabServer } from '../src/server.js';
import { buildTestApp, signUpMember, useTestDb } from '../../api/test/support/testkit.js';
import { makePartner, partnerClient, PUBLIC_URL, signInPerson, spa } from '../../api/test/support/partnerkit.js';
import { connectClient, startCollabServer, type ConnectedClient } from './support/wsClient.js';
import { storedDoc, waitFor } from './support/collabWorld.js';

describe('a partner account in live editing', () => {
  let app: ReturnType<typeof buildTestApp>;
  let account: PartnerAccount;
  let partnerToken: string;
  let running: { server: CollabServer; port: number };
  let clients: ConnectedClient[];
  useTestDb();
  beforeEach(async () => {
    app = buildTestApp({ publicUrl: PUBLIC_URL });
    partnerToken = (await makePartner()).token;
    account = (await partnerClient(app, partnerToken).open(spa())).json();
    running = await startCollabServer(undefined, { debounceMs: 20, maxDebounceMs: 50 });
    clients = [];
  });
  afterEach(async () => {
    for (const c of clients) c.destroy();
    await running.server.server.destroy();
  });

  const tokenOf = (pageId: string, principalType: 'user' | 'agent', principalId: string) =>
    signCollabToken({ tenantId: account.account_id, pageId, principalType, principalId, access: 'write' }, getCollabTokenSecret());
  const open = async (pageId: string, userId: string) => {
    const c = await connectClient({ port: running.port, documentName: documentName(account.account_id, pageId), token: tokenOf(pageId, 'user', userId) });
    clients.push(c);
    return c;
  };
  const title = (doc: Y.Doc) => doc.getMap('meta').get('title');

  it("a person's new title for a folder is put back; the page's own text is theirs to change", async () => {
    const staff = await signUpMember(app, account.account_id, 'owner');
    const id = account.folders.policies;
    const c = await open(id, staff.userId);
    c.doc.transact(() => {
      c.doc.getMap('meta').set('title', 'Mine now');
      c.doc.getMap('fields').set('note', 'kept');
    });
    await waitFor(() => title(c.doc) === 'Policies');
    await waitFor(async () => (await storedDoc(account.account_id, id)).getMap('fields').get('note') === 'kept');
    expect(title(await storedDoc(account.account_id, id))).toBe('Policies');
    // Taken out altogether, it comes back too.
    c.doc.getMap('meta').delete('title');
    await waitFor(() => title(c.doc) === 'Policies');
  });

  it("the partner's key may rename its folder, and other pages take any title", async () => {
    const staff = await signUpMember(app, account.account_id, 'owner');
    const id = account.folders.policies;
    const c = await open(id, staff.userId);
    const [bot] = await getDb().select().from(partnerAccounts);
    const session = await openDirectSession(running.server, { documentName: documentName(account.account_id, id), token: tokenOf(id, 'agent', bot!.agentId) });
    await session.transact({ source: 'agent', actorId: bot!.agentId }, (doc) => void doc.getMap('meta').set('title', 'House rules'));
    await session.close();
    await waitFor(() => title(c.doc) === 'House rules');
    c.doc.getMap('meta').set('title', 'Mine now');
    await waitFor(() => title(c.doc) === 'House rules');

    const [page] = await withTenantTx(account.account_id, (tx) => tx.select().from(documents).where(eq(documents.id, account.folders.topics)));
    const own = (await app.inject({ method: 'POST', url: '/api/v1/pages', headers: staff.headers, payload: { space_id: page!.spaceId, title: 'Mine', slug: 'mine' } })).json().id;
    const other = await open(own, staff.userId);
    other.doc.getMap('meta').set('title', 'Renamed');
    await waitFor(async () => title(await storedDoc(account.account_id, own)) === 'Renamed');
  });

  it('a person let in by the partner edits the client space, only reads the website, and is out once suspended', async () => {
    const api = partnerClient(app, partnerToken);
    const p = await signInPerson(app, api, spa().external_id);
    const token = (id: string) => ({ documentName: documentName(account.account_id, id), token: tokenOf(id, 'user', p.userId) });
    await (await openDirectSession(running.server, token(account.folders.topics))).close();
    await expect(openDirectSession(running.server, token(account.folders.website))).rejects.toMatchObject({ code: 'forbidden' });
    await api.suspend(spa().external_id);
    // The live-editing token itself is still good for some minutes.
    await expect(openDirectSession(running.server, token(account.folders.topics))).rejects.toMatchObject({ code: 'page_not_found' });
    await api.resume(spa().external_id);
    await (await openDirectSession(running.server, token(account.folders.topics))).close();
    await api.remove(spa().external_id, 'p-1');
    await expect(openDirectSession(running.server, token(account.folders.topics))).rejects.toMatchObject({ code: 'page_not_found' });
  });
});
