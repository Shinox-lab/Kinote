import { expect, test } from '@playwright/test';
import { call, openAs, seedWorld, sidebar, textFile, uploadViaApi, type World } from './support.js';

const newPage = async (request: Parameters<typeof call>[0], world: World, title: string, parentId: string | null = null, markdown = '') =>
  (
    await call<{ id: string }>(request, '/pages', {
      account: world.owner,
      tenantId: world.tenantId,
      method: 'POST',
      data: { space_id: world.spaceId, title, slug: `${title.toLowerCase().replace(/[^a-z]+/g, '-')}-${world.suffix}`, parent_id: parentId, markdown },
    })
  ).id;

test('the tab is called what is open: a page, a file over its folder, a screen', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const folder = await newPage(request, world, 'Contracts');
  await uploadViaApi(request, world, world.owner, textFile('Lease 2026.txt', 'text/plain', 'Rent.'), { parentId: folder });
  const page = await openAs(browser, world, world.owner);

  await page.goto(`/w/${world.slug}`);
  await expect(page).toHaveTitle('Home · Kinote');
  await page.goto(`/w/${world.slug}/p/${folder}`);
  await expect(page).toHaveTitle('Contracts · Kinote');
  await page.getByRole('link', { name: 'Lease 2026.txt' }).click();
  await expect(page).toHaveTitle('Lease 2026.txt · Kinote');
  await page.keyboard.press('Escape');
  await expect(page).toHaveTitle('Contracts · Kinote');
  await sidebar(page).getByRole('link', { name: 'Trash' }).click();
  await expect(page).toHaveTitle('Trash · Kinote');
});

test('a page has one menu, on its own screen and beside another; a folder is as wide as its space', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const target = await newPage(request, world, 'Opening hours', null, 'Nine to five.');
  const folder = await newPage(request, world, 'Contracts');
  await newPage(request, world, 'Lease', folder);
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto(`/w/${world.slug}/p/${target}`);
  const ORDER = ['Rename', 'Move to…', 'Download', 'Copy link', 'Details', 'Comments', 'History', 'Update search now', 'Capture here', 'Search this space', 'Turn into a collection', 'Take out of search…', 'Delete'];
  await page.getByRole('button', { name: 'Page actions' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(ORDER);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Page actions' })).toBeFocused();
  const reading = (await page.locator('article').boundingBox())!.width;
  expect(reading).toBeCloseTo(720, 0);

  // The same beside a list.
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}?peek=${target}`);
  const beside = page.getByRole('complementary', { name: 'Page preview' });
  await beside.getByRole('button', { name: 'Page actions' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(ORDER);
  await page.getByRole('menuitem', { name: 'Search this space' }).click();
  await expect(page).toHaveURL(new RegExp(`/search\\?space=${world.spaceId}`));

  await page.goto(`/w/${world.slug}/p/${folder}`);
  await expect.poll(async () => (await page.locator('article').boundingBox())!.width).toBeGreaterThan(1000);
});

test('on a phone the bar holds the menu, the title, + and ⋯, and the way up is above the title', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const folder = await newPage(request, world, 'Contracts');
  const inside = await newPage(request, world, 'A lease with a very long name that does not fit a phone', folder, 'Rent.');
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/w/${world.slug}/p/${inside}`);

  const bar = page.getByRole('banner');
  await expect(bar.getByRole('navigation', { name: 'Breadcrumb' })).toBeHidden();
  await expect(bar.locator('[data-bar-title]')).toHaveText(/^A lease with a very long name/);
  await expect(bar.getByRole('button', { name: 'New' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Contracts' }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${folder}$`));
  await page.getByRole('link', { name: 'Docs' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${world.spaceSlug}$`));
});

test('what cannot be opened says so without saying whether it exists, and leads back', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  const nobody = '00000000-0000-4000-8000-000000000000';
  for (const [path, what] of [[`p/${nobody}`, 'page'], [`f/${nobody}`, 'file'], ['s/no-such-space', 'space']] as const) {
    await page.goto(`/w/${world.slug}/${path}`);
    await expect(page.getByRole('heading', { name: `This ${what} isn't here, or you don't have access` })).toBeVisible();
  }
  await page.getByRole('main').getByRole('link', { name: 'Go to Home' }).click();
  await expect(page).toHaveTitle('Home · Kinote');
});

test('leaving a workspace and archiving a space ask in the same way; Escape closes only the question', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}`);
  await sidebar(page).getByRole('button', { name: /^Workspace: / }).click();
  await page.getByRole('menuitem', { name: 'Leave workspace…' }).click();
  const leave = page.getByRole('dialog', { name: /^Leave .*\?$/ });
  await expect(leave).toContainText('You lose access to its spaces and pages');
  await page.keyboard.press('Escape');
  await expect(leave).toHaveCount(0);

  await page.goto(`/w/${world.slug}/admin/spaces`);
  await page.getByRole('list', { name: 'Spaces' }).getByRole('button', { name: /Docs/ }).click();
  await page.getByRole('button', { name: 'Archive space' }).click();
  const archive = page.getByRole('dialog', { name: 'Archive “Docs”?' });
  await expect(archive).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(archive).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Settings & members' })).toBeVisible();
});
