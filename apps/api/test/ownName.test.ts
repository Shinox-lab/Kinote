import { expect, test } from 'vitest';
import { driveWorld } from './support/drivekit.js';
import { useTestDb } from './support/testkit.js';

useTestDb();

test('a person changes their own name, and it is the new one wherever they are named', async () => {
  const w = await driveWorld();
  const ed = await w.person({ [w.docs]: 'editor' });
  await w.page(w.docs, 'Lease', null, 'Rent is nine.', ed.headers);
  const patch = (payload: unknown) => w.app.inject({ method: 'PATCH', url: '/api/v1/me', headers: ed.headers, payload: payload as never });
  const res = await patch({ name: '  Edda Holm ' });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().user).toMatchObject({ id: ed.userId, name: 'Edda Holm' });
  expect((await w.ok(await w.call(ed.headers, 'GET', '/api/v1/me'))).user.name).toBe('Edda Holm');
  const members = await w.ok(await w.call(w.headers, 'GET', '/api/v1/members'));
  expect(members.map((m: { name: string }) => m.name)).toContain('Edda Holm');
  for (const name of ['', '   ', 'x'.repeat(201)]) expect((await patch({ name })).statusCode, name).toBe(400);
  expect((await patch({})).statusCode).toBe(400);
  // Nothing else can be changed here.
  await patch({ name: 'Edda', email: 'other@example.com' });
  expect((await w.ok(await w.call(ed.headers, 'GET', '/api/v1/me'))).user.email).not.toBe('other@example.com');
});

test('nobody is named by someone who is not signed in', async () => {
  const w = await driveWorld();
  expect((await w.app.inject({ method: 'PATCH', url: '/api/v1/me', payload: { name: 'X' } })).statusCode).toBe(401);
});
