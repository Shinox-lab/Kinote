import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { getCollabTokenSecret } from '@kinote/shared';
import { createCollabServer, type CollabServer } from '../src/server.js';
import { connectClient, type ConnectedClient } from './support/wsClient.js';
import { fragmentText, readBlocks, writeBlocks } from './support/blocks.js';
import { buildCollabWorld, storedDoc, TEST_INTERNAL_SECRET, waitFor } from './support/collabWorld.js';
import { buildTestApp, useTestDb } from '../../api/test/support/testkit.js';

/** A tab left open since before a release does not know the page's newer properties, and would drop them as it writes. */
describe('tabs built for an older page format', () => {
  const app = buildTestApp();
  let server: CollabServer;
  let port: number;
  const clients: ConnectedClient[] = [];

  beforeAll(async () => {
    server = createCollabServer({ collabTokenSecret: getCollabTokenSecret(), internalSecret: TEST_INTERNAL_SECRET, debounceMs: 20, editorFormat: 2 });
    await server.server.listen(0);
    port = server.server.address.port;
  });
  useTestDb();
  afterEach(() => {
    for (const c of clients.splice(0)) c.destroy();
  });
  afterAll(async () => {
    await server.server.destroy();
  });

  const type = (c: ConnectedClient, text: string) => writeBlocks(c.doc, [...readBlocks(c.doc), { id: `b-${text}`, type: 'paragraph', text }]);

  test('may not connect to write, so nothing they send is quietly dropped', async () => {
    const w = await buildCollabWorld(app);
    const at = { port, documentName: w.docName(w.pageA.id), token: w.token(w.pageA.id, 'user', w.editor.userId) };
    await expect(connectClient({ ...at, format: null })).rejects.toThrow(/authentication failed/);
    await expect(connectClient({ ...at, format: 1 })).rejects.toThrow(/authentication failed/);
    await expect(connectClient({ ...at, format: Number.NaN })).rejects.toThrow(/authentication failed/);
  });

  test('may go on reading, beside tabs of the format or a newer one, which write', async () => {
    const w = await buildCollabWorld(app);
    const documentName = w.docName(w.pageA.id);
    const token = w.token(w.pageA.id, 'user', w.editor.userId);
    const old = await connectClient({ port, documentName, token: w.token(w.pageA.id, 'user', w.editor.userId, 'read'), format: null });
    const now = await connectClient({ port, documentName, token, format: 2 });
    const newer = await connectClient({ port, documentName, token, format: 3 });
    clients.push(old, now, newer);

    type(old, 'from-old');
    type(now, 'from-now');
    type(newer, 'from-newer');
    await waitFor(async () => fragmentText(await storedDoc(w.tenant.id, w.pageA.id)).includes('from-newer'), 8000);
    const stored = fragmentText(await storedDoc(w.tenant.id, w.pageA.id));
    expect(stored).toContain('from-now');
    expect(stored).not.toContain('from-old');
    await waitFor(async () => fragmentText(old.doc).includes('from-newer'), 8000);
  });
});
