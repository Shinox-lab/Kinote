import { and, eq } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { auditEvents, withTenantTx } from '@kinote/db';
import { driveWorld } from './support/drivekit.js';
import { useTestDb } from './support/testkit.js';

useTestDb();

const archive = (id: string) => `/api/v1/spaces/${id}/archive`;
const restore = (id: string) => `/api/v1/spaces/${id}/restore`;

test('an admin brings an archived space back for everyone who had it, with its Trash', async () => {
  const w = await driveWorld();
  const editor = await w.person({ [w.docs]: 'editor' });
  const page = await w.page(w.docs, 'Lease', null, 'Rent is nine.');
  await w.ok(await w.call(w.headers, 'POST', '/api/v1/contents/trash', { ids: [page] }));
  await w.ok(await w.call(w.headers, 'POST', archive(w.docs)));
  expect((await w.call(editor.headers, 'GET', `/api/v1/spaces/${w.docs}`)).statusCode).toBe(404);

  // Its name and address stay its own while it is away.
  const taken = await w.call(w.headers, 'POST', '/api/v1/spaces', { name: 'Docs', slug: 'docs' });
  expect(taken.statusCode, taken.body).toBe(409);

  const back = await w.ok(await w.call(w.headers, 'POST', restore(w.docs)));
  expect(back).toMatchObject({ id: w.docs, name: 'Docs', archivedAt: null, myRole: 'admin' });
  expect((await w.ok(await w.call(editor.headers, 'GET', `/api/v1/spaces/${w.docs}`))).myRole).toBe('editor');
  const trash = await w.ok(await w.call(editor.headers, 'GET', '/api/v1/trash'));
  expect(trash.items.map((i: { title: string }) => i.title)).toEqual(['Lease']);
  const restored = await w.ok(await w.call(editor.headers, 'POST', '/api/v1/trash/restore', { ids: [page] }));
  expect(restored.failed ?? []).toEqual([]);
  await w.ok(await w.call(editor.headers, 'GET', `/api/v1/pages/${page}`));
  const log = await withTenantTx(w.tenant.id, (tx) => tx.select({ type: auditEvents.type }).from(auditEvents).where(and(eq(auditEvents.subjectId, w.docs), eq(auditEvents.type, 'space.restored'))));
  expect(log).toHaveLength(1);
});

test('admins find the archived spaces in a list of their own; the usual list and everyone else go without', async () => {
  const w = await driveWorld();
  const editor = await w.person({ [w.docs]: 'editor' });
  await w.ok(await w.call(w.headers, 'POST', archive(w.docs)));
  const names = async (h: typeof w.headers, query = '') => (await w.ok(await w.call(h, 'GET', `/api/v1/spaces${query}`))).map((s: { name: string }) => s.name);
  expect(await names(w.headers)).not.toContain('Docs');
  expect(await names(w.headers, '?archived=true')).toEqual(['Docs']);
  expect(await names(editor.headers, '?archived=true')).toEqual([]);
  await w.ok(await w.call(w.headers, 'POST', restore(w.docs)));
  expect(await names(w.headers, '?archived=true')).toEqual([]);
});

test('only by a workspace admin; asked twice, it is done once', async () => {
  const w = await driveWorld();
  const spaceAdmin = await w.person({ [w.docs]: 'admin' });
  await w.ok(await w.call(w.headers, 'POST', restore(w.docs)));
  await w.ok(await w.call(w.headers, 'POST', archive(w.docs)));
  // A space admin can't see it any more, and is told no more than that.
  const hidden = await w.call(spaceAdmin.headers, 'POST', restore(w.docs));
  expect([hidden.statusCode, hidden.json().error]).toEqual([404, 'space_not_found']);
  const twice = [await w.call(w.headers, 'POST', restore(w.docs)), await w.call(w.headers, 'POST', restore(w.docs))];
  expect(twice.map((r) => r.statusCode)).toEqual([200, 200]);
  const log = await withTenantTx(w.tenant.id, (tx) => tx.select({ id: auditEvents.id }).from(auditEvents).where(eq(auditEvents.type, 'space.restored')));
  expect(log).toHaveLength(1);
});
