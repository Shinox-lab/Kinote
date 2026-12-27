import { expect, test, type Page } from '@playwright/test';
import { call, createPageInSpace, editorOf, openAs, runPageAction, searchHas, seedWorld, textFile, typeAtEnd, uploadViaApi, type World } from './support.js';

const finder = (page: Page) => page.getByRole('dialog', { name: 'Go to a page, a file or a space' });
const rows = (page: Page) => finder(page).getByRole('option');
const newPage = async (request: Parameters<typeof call>[0], world: World, title: string, parentId: string | null = null) =>
  (
    await call<{ id: string }>(request, '/pages', {
      account: world.owner,
      tenantId: world.tenantId,
      method: 'POST',
      data: { space_id: world.spaceId, title, slug: `${title.toLowerCase().replace(/[^a-z]+/g, '-')}-${world.suffix}`, parent_id: parentId, markdown: `${title}.` },
    })
  ).id;

test('Ctrl+K: recent first, then by name; arrows and Enter open, Ctrl+Enter in a new tab, Escape gives the focus back', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const folder = await newPage(request, world, 'Contracts');
  const lease = await newPage(request, world, 'Lease of the shop', folder);
  await uploadViaApi(request, world, world.owner, textFile('Lease 2026.txt', 'text/plain', 'Rent.'));
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/trash`);
  await expect(page.getByRole('heading', { level: 1, name: 'Trash' })).toBeVisible();

  await page.keyboard.press('Control+k');
  await expect(finder(page).getByRole('combobox', { name: 'Go to' })).toBeFocused();
  await expect(rows(page).filter({ hasText: 'Lease 2026.txt' })).toBeVisible();

  await page.keyboard.type('lease');
  await expect(rows(page)).toHaveText([/Lease 2026\.txt/, /Lease of the shop.*Docs › Contracts/, 'Search inside everything for “lease”']);
  await expect(rows(page).first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(rows(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.keyboard.press('Control+Enter')]);
  await expect(tab).toHaveURL(new RegExp(`/p/${lease}$`));
  await tab.close();
  await expect(finder(page)).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/p/${lease}$`));
  await expect(finder(page)).toHaveCount(0);

  // A space by its name, and the last row searches inside everything.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('doc');
  await expect(rows(page).first()).toContainText('Docs');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/s/${world.spaceSlug}$`));
  await page.keyboard.press('Control+k');
  await page.keyboard.type('opening hours?');
  await expect(rows(page)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/search\?q=opening(%20|\+)hours%3F$/);

  const box = page.getByLabel('Search pages and files');
  await box.focus();
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Escape');
  await expect(finder(page)).toHaveCount(0);
  await expect(box).toBeFocused();
});

test('an answer that comes late never replaces a newer one', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await newPage(request, world, 'Alpha');
  await newPage(request, world, 'Zebra');
  const page = await openAs(browser, world, world.owner);
  await page.route('**/api/v1/find?q=a&*', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue().catch(() => {});
  });
  await page.goto(`/w/${world.slug}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.keyboard.type('a');
  await finder(page).getByRole('combobox').fill('zebra');
  await expect(rows(page).first()).toContainText('Zebra');
  await page.waitForTimeout(1800);
  await expect(rows(page)).toHaveText([/Zebra/, /Search inside everything for “zebra”/]);
});

test('with words selected in a page Ctrl+K makes a link; without, it finds; over a question it does nothing', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Opening hours');
  await typeAtEnd(page, 'Lights');
  await page.waitForTimeout(50); // Keys a few ms apart, as no person types them, can lose the selection.
  await page.keyboard.press('Shift+Home');
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe('Lights');
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(300);
  await expect(finder(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await editorOf(page).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Control+k');
  await expect(finder(page)).toBeVisible();
  await page.keyboard.press('Escape');

  await runPageAction(page, 'Update search now');
  await searchHas(page);
  await page.getByRole('button', { name: 'Page actions' }).click();
  await page.keyboard.press('Control+k');
  await expect(finder(page)).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(page.getByRole('dialog', { name: 'Rename page' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(finder(page)).toHaveCount(0);
});

test('on a phone the finder fills the screen; results say the page and the heading, not passages or versions', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const { id } = await call<{ id: string }>(request, '/pages', {
    account: world.owner,
    tenantId: world.tenantId,
    method: 'POST',
    data: { space_id: world.spaceId, title: 'Opening', slug: `opening-${world.suffix}`, parent_id: null, markdown: '# Lights\n\nThe lights go on at nine.' },
  });
  await call(request, `/pages/${id}/snapshot`, { account: world.owner, tenantId: world.tenantId, method: 'POST' });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/p/${id}`);
  await searchHas(page);
  await page.goto(`/w/${world.slug}/search?q=lights`);
  const results = page.getByRole('region', { name: 'Search results' });
  await expect(results.getByRole('link', { name: /Opening, under Lights/ })).toBeVisible();
  await expect(page.getByText('1 result in 1 page')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/passage|\bv1\b/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Control+k');
  expect((await finder(page).boundingBox())!.width).toBe(390);
});
