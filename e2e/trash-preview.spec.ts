import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addMember, call, dropFiles, openAs, replaceViaApi, rowOf, rowsOf, seedWorld, sidebar, textFile, uploadViaApi, type World } from './support.js';

const at = (world: World) => `/w/${world.slug}/s/${world.spaceSlug}`;
const messages = (page: Page) => page.getByRole('region', { name: 'Messages' });
const folder = async (request: APIRequestContext, world: World, name: string, parent: string | null = null) =>
  (await call<{ id: string }>(request, '/contents/folders', { account: world.owner, tenantId: world.tenantId, method: 'POST', data: { space_id: world.spaceId, parent_id: parent, name } })).id;
const file = (request: APIRequestContext, world: World, name: string, text = name) =>
  uploadViaApi(request, world, world.owner, textFile(name, 'text/plain', `${text} ${world.suffix}`));
const preview = (page: Page, name: string) => page.getByRole('dialog', { name: `Preview of ${name}` });

test('a folder deleted with what is in it is one line in Trash, found by name, and comes back whole', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const contracts = await folder(request, world, 'Contracts');
  const old = await folder(request, world, '2025', contracts);
  await folder(request, world, 'Signed', old);
  await folder(request, world, 'Other');
  const page = await openAs(browser, world, world.owner);

  await page.goto(`/w/${world.slug}/p/${contracts}`);
  await rowOf(page, '2025').focus();
  await page.keyboard.press('Delete');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(messages(page)).toContainText('Undo');
  await sidebar(page).getByRole('link', { name: 'Trash' }).click();
  await expect(rowsOf(page)).toHaveCount(1);
  const row = page.getByRole('row', { name: /^2025, and 1 item inside, was in Docs › Contracts/ });
  await expect(row).toContainText('deleted just now by Olive Owner');

  const search = page.getByRole('searchbox', { name: 'Search in Trash' });
  await search.fill('nothing like it');
  await expect(page.getByText('Nothing in Trash is called “nothing like it”.')).toBeVisible();
  await search.fill('202');
  await expect(row).toBeVisible();
  await row.focus();
  await page.keyboard.press('Space');
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.getByRole('toolbar', { name: 'Selected items' }).getByRole('button', { name: 'Restore' }).click();
  await expect(messages(page)).toContainText('Restored “2025” to Contracts.');
  await page.goto(`/w/${world.slug}/p/${old}`);
  await expect(rowOf(page, 'Signed')).toBeVisible();
});

test('someone who can only read has nothing to restore', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vic Viewer', 'viewer');
  const id = await folder(request, world, 'Plans');
  await call(request, '/contents/trash', { account: world.owner, tenantId: world.tenantId, method: 'POST', data: { ids: [id] } });
  const page = await openAs(browser, world, viewer);
  await page.goto(`/w/${world.slug}/trash`);
  await expect(page.getByText('Trash is empty.')).toBeVisible();
});

test('a file opens over the list: arrows go on, Esc, Space and Back close it where it was, and its link is its own page', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const b = await file(request, world, 'B.txt', 'Second words');
  await file(request, world, 'A.txt', 'First words');
  await file(request, world, 'C.txt', 'Third words');
  const page = await openAs(browser, world, world.owner);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(at(world));

  await rowOf(page, 'A.txt').getByRole('link', { name: 'A.txt' }).click();
  await expect(preview(page, 'A.txt')).toContainText('First words');
  await expect(preview(page, 'A.txt')).toContainText('1 of 3');
  await page.keyboard.press('ArrowRight');
  await expect(preview(page, 'B.txt')).toContainText('Second words');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(preview(page, 'C.txt')).toContainText('Third words');
  await page.keyboard.press('ArrowLeft');
  await expect(preview(page, 'B.txt')).toBeVisible();

  await page.getByRole('button', { name: 'Actions for B.txt' }).last().click();
  await page.getByRole('menuitem', { name: 'Copy link' }).click();
  await expect(messages(page)).toContainText('Link copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${new URL(page.url()).origin}/w/${world.slug}/f/${b}`);

  // One step back closes it, however many files were looked at.
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${at(world)}$`));
  await expect(rowOf(page, 'B.txt')).toBeFocused();

  for (const key of ['Escape', 'Space']) {
    await page.keyboard.press('Enter');
    await expect(preview(page, 'B.txt')).toContainText('Second words');
    await page.keyboard.press(key);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(rowOf(page, 'B.txt')).toBeFocused();
  }

  // Straight from its address, with nothing behind it to go back to.
  await page.goto(`${at(world)}?preview=${b}`);
  await expect(preview(page, 'B.txt')).toContainText('Second words');
  await page.getByRole('button', { name: 'Close preview' }).click();
  await expect(rowsOf(page)).toHaveCount(3);
  await rowOf(page, 'B.txt').getByRole('link', { name: 'B.txt' }).click();
  await page.getByRole('link', { name: 'Open full page' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'B.txt' })).toBeVisible();
});

test('deleting in the preview goes on to the next file, and a file let go on it lands beside it', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await file(request, world, 'A.txt');
  await file(request, world, 'B.txt');
  const page = await openAs(browser, world, world.owner);
  await page.goto(at(world));
  await rowOf(page, 'A.txt').getByRole('link', { name: 'A.txt' }).click();
  await dropFiles(page, preview(page, 'A.txt'), [{ name: 'New.txt', type: 'text/plain', text: `New ${world.suffix}` }], { release: false });
  await expect(page.getByText('Add next to this file')).toBeVisible();
  await dropFiles(page, preview(page, 'A.txt'), [{ name: 'New.txt', type: 'text/plain', text: `New ${world.suffix}` }]);
  await expect(preview(page, 'A.txt')).toContainText('of 3');
  await page.getByRole('button', { name: 'Actions for A.txt' }).last().click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(preview(page, 'B.txt')).toBeVisible();
  await expect(messages(page)).toContainText('Undo');
});

test('Details say where a file is and who added it, and bring back an earlier version', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const id = await file(request, world, 'Prices.txt', 'Old prices');
  await replaceViaApi(request, world, world.owner, id, textFile('Prices.txt', 'text/plain', `New prices ${world.suffix}`));
  const page = await openAs(browser, world, world.owner);
  await page.goto(at(world));
  await page.getByRole('button', { name: 'Actions for Prices.txt' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const details = page.getByRole('complementary', { name: 'About Prices.txt' });
  await expect(details).toContainText('Docs');
  await expect(details).toContainText(/Just now by (You|Olive Owner)/);
  await details.getByRole('tab', { name: 'History' }).click();
  await details.getByRole('button', { name: 'Bring back version 1' }).click();
  await expect(messages(page)).toContainText('Version 1 is back, as version 3.');
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await rowOf(page, 'Prices.txt').getByRole('link', { name: 'Prices.txt' }).click();
  await expect(preview(page, 'Prices.txt')).toContainText('Old prices');
});
