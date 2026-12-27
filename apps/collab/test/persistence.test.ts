import { describe, test, afterEach, expect } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import { pageFiles, pages, withTenantTx } from '@kinote/db';
import { getCollabTokenSecret } from '@kinote/shared';
import { createCollabServer, openDirectSession, type CollabServer } from '../src/server.js';
import { connectClient, type ConnectedClient } from './support/wsClient.js';
import { BLOCK_FRAGMENT, readBlocks, writeBlocks, fragmentText } from './support/blocks.js';
import {
  buildCollabWorld,
  storedDoc,
  TEST_INTERNAL_SECRET,
  waitFor,
} from './support/collabWorld.js';
import { buildTestApp, useTestDb } from '../../api/test/support/testkit.js';

/**
 * Live content is saved continuously: a websocket edit reaches
 * `pages.ydoc_state` through the debounced store hook while the client is
 * still connected, and a fresh server instance on the same database serves it.
 */
describe('collab persistence', () => {
  const app = buildTestApp();
  const servers: CollabServer[] = [];
  const clients: ConnectedClient[] = [];

  useTestDb();

  afterEach(async () => {
    for (const c of clients.splice(0)) c.destroy();
    for (const s of servers.splice(0)) await s.server.destroy();
  });

  async function start(): Promise<{ server: CollabServer; port: number }> {
    // The production debounce (1000 ms, max 5000 ms): the poll below allows 8 s.
    const server = createCollabServer({
      collabTokenSecret: getCollabTokenSecret(),
      internalSecret: TEST_INTERNAL_SECRET,
    });
    servers.push(server);
    await server.server.listen(0);
    return { server, port: server.server.address.port };
  }

  test('a websocket edit is stored and a second server instance serves it', async () => {
    const w = await buildCollabWorld(app);
    const name = w.docName(w.pageA.id);
    const token = () => w.token(w.pageA.id, 'user', w.editor.userId);
    const TEXT = 'Typed over the websocket and never lost';

    const first = await start();
    const client = await connectClient({ port: first.port, documentName: name, token: token() });
    clients.push(client);
    writeBlocks(client.doc, [
      ...readBlocks(client.doc),
      { id: 'persisted-paragraph', type: 'paragraph', text: TEXT },
    ]);

    // Stored while the client is still connected (no disconnect flush).
    await waitFor(
      async () => fragmentText(await storedDoc(w.tenant.id, w.pageA.id)).includes(TEXT),
      8000
    );

    client.destroy();
    clients.splice(clients.indexOf(client), 1);
    await first.server.server.destroy();
    servers.splice(servers.indexOf(first.server), 1);

    const second = await start();
    const reader = await connectClient({ port: second.port, documentName: name, token: token() });
    clients.push(reader);
    expect(fragmentText(reader.doc)).toContain(TEXT);
    expect(readBlocks(reader.doc).map((b) => b.id)).toContain('persisted-paragraph');
  });

  test('storing a page lists the files it shows', async () => {
    const w = await buildCollabWorld(app);
    const { port } = await start();
    const client = await connectClient({ port, documentName: w.docName(w.pageA.id), token: w.token(w.pageA.id, 'user', w.editor.userId) });
    clients.push(client);
    const FILE = 'aaaaaaaa-2222-4333-8444-555555555555';
    const listed = () =>
      withTenantTx(w.tenant.id, async (tx) => ({
        files: (await tx.select().from(pageFiles).where(eq(pageFiles.pageId, w.pageA.id))).map((r) => r.fileId),
        current: (await tx.select({ now: sql<boolean>`${pages.filesListedAt} >= ${pages.liveUpdatedAt}` }).from(pages).where(eq(pages.documentId, w.pageA.id)))[0]!.now,
      }));
    writeBlocks(client.doc, [{ id: 'e', type: 'fileEmbed', props: { documentId: FILE, name: 'x' }, content: [], children: [] }, { id: 'p', type: 'paragraph', text: 'x' }]);
    await waitFor(async () => (await listed()).files.length === 1, 8000);
    expect(await listed()).toEqual({ files: [FILE], current: true });
    writeBlocks(client.doc, [{ id: 'p', type: 'paragraph', text: 'x' }]);
    await waitFor(async () => (await listed()).files.length === 0, 8000);
  });

  test('a click that adds an empty line at the end, or a comment, is stored and changes nothing of the page; words do', async () => {
    const w = await buildCollabWorld(app);
    const { port } = await start();
    const client = await connectClient({ port, documentName: w.docName(w.pageA.id), token: w.token(w.pageA.id, 'user', w.editor.userId) });
    clients.push(client);
    const row = () =>
      withTenantTx(w.tenant.id, async (tx) => (await tx.select({ changed: pages.liveChangedSinceSnapshot, at: pages.liveUpdatedAt }).from(pages).where(eq(pages.documentId, w.pageA.id)))[0]!);
    const stored = async (what: string) => fragmentText(await storedDoc(w.tenant.id, w.pageA.id)).includes(what);
    writeBlocks(client.doc, [{ id: 'one', type: 'paragraph', text: 'Hello world' }]);
    await waitFor(() => stored('Hello world'), 8000);
    await waitFor(async () => (await row()).changed, 8000);
    await withTenantTx(w.tenant.id, (tx) => tx.update(pages).set({ liveChangedSinceSnapshot: false }).where(eq(pages.documentId, w.pageA.id)));
    const before = await row();

    writeBlocks(client.doc, [...readBlocks(client.doc), { id: 'the-end', type: 'paragraph', text: '' }]);
    await waitFor(() => stored('the-end'), 8000);
    expect(await row()).toEqual(before);

    const words = (n: Y.XmlFragment): Y.XmlText => n.toArray().map((c) => (c instanceof Y.XmlText ? c : words(c as Y.XmlElement))).find((t) => t && t.length > 0)!;
    words(client.doc.getXmlFragment(BLOCK_FRAGMENT)).format(0, 5, { comment: { threadId: 'thread-1', orphan: false } });
    await waitFor(() => stored('thread-1'), 8000);
    expect(await row()).toEqual(before);

    words(client.doc.getXmlFragment(BLOCK_FRAGMENT)).format(0, 5, { bold: true });
    await waitFor(async () => (await row()).changed, 8000);
  });

  test('a second unload of an old copy leaves the copy people are on: what they type is seen by others and stored', async () => {
    const w = await buildCollabWorld(app);
    const name = w.docName(w.pageA.id);
    const token = () => w.token(w.pageA.id, 'user', w.editor.userId);
    const { server, port } = await start();
    // The server edits the page by itself; the library unloads such a copy twice.
    const session = await openDirectSession(server, { documentName: name, token: token() });
    const old = server.documents.get(name)!;
    await session.close();
    await waitFor(async () => !server.documents.has(name), 8000);

    const writer = await connectClient({ port, documentName: name, token: token() });
    clients.push(writer);
    await server.unloadDocument(old);

    const reader = await connectClient({ port, documentName: name, token: token() });
    clients.push(reader);
    writeBlocks(writer.doc, [{ id: 'seen', type: 'paragraph', text: 'Seen by both' }]);
    await waitFor(async () => fragmentText(reader.doc).includes('Seen by both'), 8000);
    await waitFor(async () => fragmentText(await storedDoc(w.tenant.id, w.pageA.id)).includes('Seen by both'), 8000);
  });
});
