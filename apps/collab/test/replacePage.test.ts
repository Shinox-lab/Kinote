import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { and, eq } from 'drizzle-orm';
import { blockActivity, pages, withTenantTx } from '@kinote/db';
import { docFingerprint } from '@kinote/core';
import type { CollabServer } from '../src/server.js';
import { replacePageParts } from '../src/blockOps.js';
import { connectClient, startCollabServer, type ConnectedClient } from './support/wsClient.js';
import { BLOCK_FRAGMENT, fragmentText, readBlocks, writeBlocks } from './support/blocks.js';
import { buildCollabWorld, storedDoc, TEST_INTERNAL_SECRET, waitFor } from './support/collabWorld.js';
import { buildTestApp, useTestDb } from '../../api/test/support/testkit.js';

const paragraph = (id: string, text: string, children: unknown[] = []) => ({ id, type: 'paragraph', props: {}, content: [{ type: 'text', text, styles: {} }], children });
const texts = (doc: Y.Doc) => readBlocks(doc).map((b) => b.content.map((c: any) => c.text).join(''));
const abc = [
  { id: 'a', type: 'paragraph', text: 'A' },
  { id: 'b', type: 'paragraph', text: 'B' },
  { id: 'c', type: 'paragraph', text: 'C' },
] as const;

describe('docFingerprint', () => {
  test('the same after storing and loading; different after typing or deleting', () => {
    const doc = new Y.Doc();
    writeBlocks(doc, [...abc]);
    const before = docFingerprint(doc);
    const loaded = new Y.Doc();
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(doc));
    expect(docFingerprint(loaded)).toBe(before);
    const group = loaded.getXmlFragment(BLOCK_FRAGMENT).get(0) as Y.XmlElement;
    group.delete(1, 1);
    const deleted = docFingerprint(loaded);
    expect(deleted).not.toBe(before);
    doc.getMap('meta').set('title', 'x');
    expect(docFingerprint(doc)).not.toBe(before);
  });
});

describe('replacePageParts', () => {
  test('kept blocks are not touched; the rest is removed and written in order', () => {
    const doc = new Y.Doc();
    writeBlocks(doc, [...abc]);
    const fragment = doc.getXmlFragment(BLOCK_FRAGMENT);
    const group = fragment.get(0) as Y.XmlElement;
    const kept = [group.get(0), group.get(2)];
    replacePageParts(fragment, [{ block: paragraph('n', 'new') }, { keep: 'a' }, { block: paragraph('b', "B'") }, { keep: 'c' }, { block: paragraph('z', 'end') }]);
    expect(texts(doc)).toEqual(['new', 'A', "B'", 'C', 'end']);
    expect(readBlocks(doc).map((b) => b.id)).toEqual(['n', 'a', 'b', 'c', 'z']);
    expect([group.get(1), group.get(3)]).toEqual(kept);
    expect(group.get(1)).toBe(kept[0]);
  });

  test('a rewritten block does not take over the old nested items', () => {
    const doc = new Y.Doc();
    replacePageParts(doc.getXmlFragment(BLOCK_FRAGMENT), [{ block: paragraph('a', 'A', [paragraph('in', 'inner')]) }]);
    replacePageParts(doc.getXmlFragment(BLOCK_FRAGMENT), [{ block: paragraph('a', "A'") }]);
    expect(readBlocks(doc)[0].children).toEqual([]);
    expect(texts(doc)).toEqual(["A'"]);
  });

  test('writes a page that never had content', () => {
    const doc = new Y.Doc();
    replacePageParts(doc.getXmlFragment(BLOCK_FRAGMENT), [{ block: paragraph('n', 'one') }, { block: paragraph('m', 'two') }]);
    expect(texts(doc)).toEqual(['one', 'two']);
  });

  test('a kept block that is not there, or out of order, changes nothing', () => {
    for (const parts of [[{ keep: 'gone' }], [{ keep: 'b' }, { keep: 'a' }], [{ keep: 'a' }, { keep: 'a' }]]) {
      const doc = new Y.Doc();
      writeBlocks(doc, [...abc]);
      expect(() => replacePageParts(doc.getXmlFragment(BLOCK_FRAGMENT), parts)).toThrow();
      expect(texts(doc)).toEqual(['A', 'B', 'C']);
    }
  });
});

describe('POST /internal/replace-page', () => {
  const app = buildTestApp();
  const clients: ConnectedClient[] = [];
  let server: CollabServer;
  let port: number;
  beforeAll(async () => {
    ({ server, port } = await startCollabServer(undefined, { debounceMs: 60_000, maxDebounceMs: 60_000 }));
  });
  useTestDb();
  afterEach(() => clients.splice(0).forEach((c) => c.destroy()));
  afterAll(async () => {
    await server.server.destroy();
  });
  const call = (json: unknown) =>
    fetch(`http://127.0.0.1:${port}/internal/replace-page`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-secret': TEST_INTERNAL_SECRET },
      body: JSON.stringify(json),
    });

  async function seededWorld() {
    const w = await buildCollabWorld(app);
    const world = { ...w, pageId: w.pageA.id as string };
    const name = w.docName(w.pageA.id);
    const actor = { type: 'agent' as const, id: world.agentId };
    const seed = new Y.Doc();
    Y.applyUpdate(seed, Y.encodeStateAsUpdate(await storedDoc(world.tenant.id, world.pageId)));
    const res = await call({ documentName: name, title: 'Page', actor, expected: docFingerprint(seed), parts: [{ block: paragraph('a', 'A') }, { block: paragraph('b', 'B') }] });
    expect(res.status, await res.text()).toBe(204);
    return { world, name, actor };
  }

  test('writes the title and the changed blocks, as the agent, and stores them', async () => {
    const { world, name, actor } = await seededWorld();
    await withTenantTx(world.tenant.id, (tx) => tx.delete(blockActivity));
    const expected = docFingerprint(await storedDoc(world.tenant.id, world.pageId));
    const res = await call({ documentName: name, title: 'New title', actor, expected, parts: [{ keep: 'a' }, { block: paragraph('b', "B'") }] });
    expect(res.status).toBe(204);
    const stored = await storedDoc(world.tenant.id, world.pageId);
    expect(texts(stored)).toEqual(['A', "B'"]);
    expect(stored.getMap('meta').get('title')).toBe('New title');
    const touched = await withTenantTx(world.tenant.id, (tx) => tx.select().from(blockActivity).where(eq(blockActivity.pageId, world.pageId)));
    expect(touched.map((r) => [r.blockId, r.actorType, r.actorId])).toEqual([['b', 'agent', world.agentId]]);
    const [page] = await withTenantTx(world.tenant.id, (tx) => tx.select().from(pages).where(and(eq(pages.tenantId, world.tenant.id), eq(pages.documentId, world.pageId))));
    expect(page!.agentChangedAt).not.toBeNull();
  });

  test('a page someone typed on since is 409 and keeps what they typed', async () => {
    const { world, name, actor } = await seededWorld();
    const expected = docFingerprint(await storedDoc(world.tenant.id, world.pageId));
    const client = await connectClient({ port, documentName: name, token: world.token(world.pageId, 'user', world.editor.userId) });
    clients.push(client);
    writeBlocks(client.doc, [...readBlocks(client.doc), { id: 'typed', type: 'paragraph', text: 'typed by a person' }]);
    await waitFor(() => fragmentText(server.documents.get(name)!).includes('typed by a person'));
    const res = await call({ documentName: name, title: 'Page', actor, expected, parts: [{ block: paragraph('x', 'overwritten') }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('block_changed');
    expect(fragmentText(server.documents.get(name)!)).toContain('typed by a person');
    expect(fragmentText(server.documents.get(name)!)).not.toContain('overwritten');
  });

  test('an invalid body or a person as its actor is 400', async () => {
    const { world, name, actor } = await seededWorld();
    const expected = docFingerprint(await storedDoc(world.tenant.id, world.pageId));
    const good = { documentName: name, title: 'T', actor, expected, parts: [{ keep: 'a' }] };
    for (const bad of [{ ...good, parts: [] }, { ...good, expected: undefined }, { ...good, title: ' ' }, { ...good, actor: { type: 'user', id: world.owner.userId } }]) {
      expect((await call(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call({ ...good, parts: [{ keep: 'gone' }] })).status).toBe(404);
    expect(texts(await storedDoc(world.tenant.id, world.pageId))).toEqual(['A', 'B']);
  });
});
