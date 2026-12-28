import { expect, test, type Page } from '@playwright/test';
import { addMember, call, expectConnected, openAs, rowOf, runPageAction, seedWorld, textFile, typeAtEnd, uploadViaApi, waitForFileBadge, type World } from './support.js';

const panel = (page: Page, title: string) => page.getByRole('complementary', { name: `About ${title}` });
const sheet = (page: Page, title: string) => page.getByRole('dialog', { name: `About ${title}` });
const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'About it' }).getByRole('tab', { name });
const newPage = async (request: Parameters<typeof call>[0], world: World, title: string, markdown = `${title}.`) =>
  (
    await call<{ id: string }>(request, '/pages', {
      account: world.owner,
      tenantId: world.tenantId,
      method: 'POST',
      data: { space_id: world.spaceId, title, slug: `${title.toLowerCase().replace(/[^a-z]+/g, '-')}-${world.suffix}`, parent_id: null, markdown },
    })
  ).id;

test('a page has Details, Comments and History in one place, one at a time; the page makes room, and Escape gives the focus back', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const id = await newPage(request, world, 'Opening hours');
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`/w/${world.slug}/p/${id}`);
  await expectConnected(page);
  await runPageAction(page, 'History');
  await expect(panel(page, 'Opening hours')).toBeFocused();
  await expect(tab(page, 'History')).toHaveAttribute('aria-selected', 'true');
  const box = (await panel(page, 'Opening hours').boundingBox())!;
  const article = (await page.locator('article').boundingBox())!;
  expect(article.x + article.width).toBeLessThanOrEqual(box.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await tab(page, 'Details').click();
  await expect(panel(page, 'Opening hours')).toContainText('Docs');
  await expect(page.getByRole('list', { name: 'Versions' })).toHaveCount(0);
  await tab(page, 'Details').press('ArrowRight');
  await expect(tab(page, 'Comments')).toBeFocused();
  await expect(page.getByRole('region', { name: 'Comments' })).toBeVisible();

  // One may go on writing with it open: Escape there is the page's own.
  await typeAtEnd(page, ' From nine.');
  await page.keyboard.press('Escape');
  await expect(panel(page, 'Opening hours')).toBeVisible();
  await tab(page, 'Comments').focus();
  await page.keyboard.press('Escape');
  await expect(panel(page, 'Opening hours')).toHaveCount(0);
  await runPageAction(page, 'Details');
  await expect(panel(page, 'Opening hours')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Page actions' })).toBeFocused();
});

test('below 1200 it lies over the screen, and on a phone it is all of it', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const id = await newPage(request, world, 'Opening hours');
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`/w/${world.slug}/p/${id}`);
  await expectConnected(page);
  const before = (await page.locator('article').boundingBox())!;
  await runPageAction(page, 'Details');
  await expect(sheet(page, 'Opening hours')).toBeVisible();
  expect((await page.locator('article').boundingBox())!.width).toBe(before.width);
  await page.mouse.click(300, 400);
  await expect(sheet(page, 'Opening hours')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await runPageAction(page, 'History');
  expect((await sheet(page, 'Opening hours').boundingBox())!.width).toBe(390);
  await page.getByRole('button', { name: 'Close panel' }).click();
  await expect(page.getByRole('button', { name: 'Page actions' })).toBeFocused();
});

test('a file: details, what search reads for editors only, and a version by its link', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vera Viewer', 'viewer');
  const id = await uploadViaApi(request, world, world.owner, textFile('Prices.txt', 'text/plain', `Lamps cost nine ${world.suffix}`));
  await waitForFileBadge(request, world, world.owner, id, /^Indexed/);
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`/w/${world.slug}/f/${id}`);
  await page.getByRole('main').getByRole('button', { name: 'Details' }).click();
  const about = panel(page, 'Prices.txt');
  await expect(about).toContainText('TXT');
  await expect(page.getByRole('list', { name: 'Text search reads' })).toHaveCount(0);
  await about.getByRole('button', { name: 'What search reads' }).click();
  await expect(page.getByRole('list', { name: 'Text search reads' })).toContainText('Lamps cost nine');
  await expect(about).not.toContainText(/chunk|index/i);
  await tab(page, 'History').click();
  await about.getByRole('link', { name: 'Version 1' }).click();
  await expect(page).toHaveURL(/\?v=/);
  await expect(about).toContainText('Showing');

  const reader = await openAs(browser, world, viewer);
  await reader.setViewportSize({ width: 1300, height: 900 });
  await reader.goto(`/w/${world.slug}/f/${id}`);
  await reader.getByRole('main').getByRole('button', { name: 'Details' }).click();
  await expect(panel(reader, 'Prices.txt')).toContainText('Docs');
  await expect(reader.getByRole('button', { name: 'What search reads' })).toHaveCount(0);
});

test('someone who only reads sees what was published in the history, not what waits or was turned down', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: true });
  const reviewer = await addMember(request, world, 'Rita Reviewer', 'reviewer');
  const viewer = await addMember(request, world, 'Vera Viewer', 'viewer');
  const id = await newPage(request, world, 'Opening hours');
  const shot = () => call<{ id: string }>(request, `/pages/${id}/snapshot`, { account: world.owner, tenantId: world.tenantId, method: 'POST' });
  const first = await shot();
  await call(request, `/versions/${first.id}/reject`, { account: reviewer, tenantId: world.tenantId, method: 'POST', data: { review_note: 'Too short' } });

  const page = await openAs(browser, world, viewer);
  await page.goto(`/w/${world.slug}/p/${id}`);
  await runPageAction(page, 'History');
  await expect(panel(page, 'Opening hours')).toContainText('This page has no saved versions yet.');
  await expect(page.getByRole('tab', { name: 'Changes' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Too short');
  await expect(page.locator('body')).not.toContainText(/Rita|not approved/i);
});

test('beside a list and in the preview it is the same panel; it goes along to the next file', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await uploadViaApi(request, world, world.owner, textFile('A.txt', 'text/plain', `first ${world.suffix}`));
  await uploadViaApi(request, world, world.owner, textFile('B.txt', 'text/plain', `second ${world.suffix}`));
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  await rowOf(page, 'A.txt').getByRole('button', { name: 'Actions for A.txt' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  await expect(panel(page, 'A.txt')).toHaveCount(1);
  await rowOf(page, 'A.txt').getByRole('link', { name: 'A.txt' }).click();
  await expect(page.getByRole('dialog', { name: 'Preview of A.txt' })).toBeVisible();
  await expect(panel(page, 'A.txt')).toHaveCount(1);
  await tab(page, 'History').click();
  await page.getByRole('button', { name: 'Next file' }).click();
  await expect(panel(page, 'B.txt')).toBeVisible();
  await expect(tab(page, 'History')).toHaveAttribute('aria-selected', 'true');
  await tab(page, 'History').focus();
  await page.keyboard.press('Escape');
  await expect(panel(page, 'B.txt')).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Preview of B.txt' })).toBeVisible();
});
