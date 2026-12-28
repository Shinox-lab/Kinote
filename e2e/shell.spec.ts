import { expect, test, type Locator, type Page } from '@playwright/test';
import { addMember, call, editorOf, openAs, seedWorld, uploadViaApi } from './support.js';

const sidebar = (page: Page): Locator => page.getByRole('complementary', { name: 'Sidebar' });

test('the sidebar leads with Home, then Capture, Search, Reviews, and Notifications; Settings opens from the account menu', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}`);

  const main = sidebar(page).getByRole('list', { name: 'Main' });
  await expect(main.getByRole('link')).toHaveText(['Home', 'Capture', /^Search/, 'Reviews', 'Notifications']);
  await expect(main.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');

  await main.getByRole('link', { name: 'Search' }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${world.slug}/search$`));
  await expect(main.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current', 'page');

  await sidebar(page).getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Settings & members' }).click();
  const panel = page.getByRole('dialog', { name: 'Settings & members' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Close settings' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/w/${world.slug}/search$`));
});

test('a member sees the tree but no Settings link', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const member = await addMember(request, world, 'Vera Viewer', 'viewer');
  const page = await openAs(browser, world, member);
  await page.goto(`/w/${world.slug}`);

  await expect(sidebar(page).getByRole('list', { name: 'Main' }).getByRole('link', { name: 'Home' })).toBeVisible();
  await sidebar(page).getByRole('button', { name: 'Account' }).click();
  await expect(page.getByRole('menuitem', { name: 'Settings & members' })).toHaveCount(0);
});

test('the sidebar is a column on a desktop and a slide-over below 1024', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto(`/w/${world.slug}`);
  await expect(sidebar(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Open sidebar' })).toHaveCount(0);

  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(sidebar(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible();
});

test('the page breadcrumb and menu live in the top bar', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const { id: pageId } = await call<{ id: string }>(request, '/pages', {
    account: world.owner,
    tenantId: world.tenantId,
    method: 'POST',
    data: { space_id: world.spaceId, title: 'Notes', slug: `notes-${world.suffix}`, parent_id: null, markdown: 'Notes text.' },
  });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/p/${pageId}`);

  const banner = page.getByRole('banner');
  await expect(banner.getByRole('navigation', { name: 'Breadcrumb' })).toBeVisible();
  await expect(banner.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Notes');
  await expect(banner.getByRole('button', { name: 'Page actions' })).toBeVisible();
  // No second breadcrumb in the document column.
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(1);

  // The file's breadcrumb and menu use the same bar.
  const fileId = await uploadViaApi(request, world, world.owner, {
    name: 'notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Notes'),
  });
  await page.goto(`/w/${world.slug}/f/${fileId}`);
  await expect(page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('button', { name: 'File actions' })).toBeVisible();
});

test('a long title keeps the page menu in reach', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const title = 'A very long page title that keeps going and going until the sidebar and the top bar have to truncate it';
  const { id: pageId } = await call<{ id: string }>(request, '/pages', {
    account: world.owner,
    tenantId: world.tenantId,
    method: 'POST',
    data: { space_id: world.spaceId, title, slug: `long-${world.suffix}`, parent_id: null, markdown: 'Long title.' },
  });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/p/${pageId}`);

  await expect(page.getByRole('banner').getByRole('button', { name: 'Page actions' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('the top-bar breadcrumb stays one line with long nested names', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const long = (name: string) => `${name} with a long name that has to truncate in the bar`;
  const mk = async (title: string, slug: string, parentId: string | null) =>
    (
      await call<{ id: string }>(request, '/pages', {
        account: world.owner,
        tenantId: world.tenantId,
        method: 'POST',
        data: { space_id: world.spaceId, title, slug, parent_id: parentId, markdown: `${title} text.` },
      })
    ).id;
  const a = await mk(long('Parent A'), `pa-${world.suffix}`, null);
  const b = await mk(long('Parent B'), `pb-${world.suffix}`, a);
  const c = await mk(long('Parent C'), `pc-${world.suffix}`, b);
  const child = await mk(long('Child'), `child-${world.suffix}`, c);
  const page = await openAs(browser, world, world.owner);

  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/w/${world.slug}/p/${child}`);
    const nav = page.getByRole('banner').getByRole('navigation', { name: 'Breadcrumb' });
    await expect(nav).toBeVisible();
    const box = await nav.boundingBox();
    expect(box?.height, `breadcrumb at ${width}`).toBeLessThanOrEqual(30);
    await expect(page.getByRole('banner').getByRole('button', { name: 'Page actions' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
});

test('the collapsed sidebar reopens from the sticky top bar after scrolling', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const markdown = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}: the page has to be long enough to scroll.`).join('\n\n');
  const { id: pageId } = await call<{ id: string }>(request, '/pages', {
    account: world.owner,
    tenantId: world.tenantId,
    method: 'POST',
    data: { space_id: world.spaceId, title: 'Long page', slug: `long-page-${world.suffix}`, parent_id: null, markdown },
  });
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.goto(`/w/${world.slug}/p/${pageId}`);
  await expect(editorOf(page)).toContainText('Paragraph 80');

  const open = page.getByRole('banner').getByRole('button', { name: 'Open sidebar' });
  await expect(open).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(open).toBeInViewport();
  await open.click();
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeVisible();
});
