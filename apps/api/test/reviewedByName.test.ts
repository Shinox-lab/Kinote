import { expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb, users } from '@kinote/db';
import { driveWorld } from './support/drivekit.js';
import { useTestDb } from './support/testkit.js';

useTestDb();

test('who turned a page or a file down is named for those who write there, and for nobody else', async () => {
  const w = await driveWorld();
  const reviewer = await w.person({ [w.strict]: 'reviewer' });
  const editor = await w.person({ [w.strict]: 'editor' });
  const viewer = await w.person({ [w.strict]: 'viewer' });
  const page = await w.page(w.strict, 'Leave policy', null, 'Twenty days.');
  const file = await w.upload(w.strict, 'Rates.txt');
  const [{ name }] = (await getDb().select({ name: users.name }).from(users).where(eq(users.id, reviewer.userId))) as [{ name: string }];
  const read = async (what: string, h: typeof w.headers) => w.ok(await w.call(h, 'GET', `/api/v1/${what}`));

  expect((await read(`pages/${page}?meta=1`, editor.headers)).reviewedByName).toBeNull();
  for (const what of [`pages/${page}`, `files/${file}`]) {
    const { latestVersion } = await read(what, reviewer.headers);
    await w.ok(await w.call(reviewer.headers, 'POST', `/api/v1/versions/${latestVersion.id}/reject`, { review_note: 'The number is wrong.' }));
    const told = await read(what, editor.headers);
    expect(told.latestVersion).toMatchObject({ status: 'rejected', reviewNote: 'The number is wrong.' });
    expect(told.reviewedByName).toBe(name);
    expect((await read(what, viewer.headers)).reviewedByName).toBeNull();
  }
});
