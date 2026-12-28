import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addMember, call, chooseNew, expectConnected, newPageHere, openAs, rowOf, rowsOf, seedWorld, textFile, typeAtEnd, uploadViaApi, type World } from './support.js';

const at = (world: World, path = `/s/${world.spaceSlug}`) => `/w/${world.slug}${path}`;
const toast = (page: Page) => page.getByRole('region', { name: 'Messages' });
const makeFolder = (request: APIRequestContext, world: World, name: string, parent: string | null = null) =>
  call<{ id: string }>(request, '/contents/folders', {
    account: world.owner,
    tenantId: world.tenantId,
    method: 'POST',
    data: { space_id: world.spaceId, parent_id: parent, name },
  });

test('a folder is made, filled, renamed, moved, deleted and brought back without touching the mouse', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(at(world));
  await expect(page.getByText('This folder is empty. Drop files here, or use + New.')).toBeVisible();

  // Made: the menu opens on its first entry, and the new row has the focus.
  const fresh = page.getByRole('main').getByRole('button', { name: 'New', exact: true });
  const folder = async (name: string) => {
    await fresh.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Folder', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('textbox', { name: 'Name of the new folder' })).toBeFocused();
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await expect(rowOf(page, name)).toBeFocused();
  };
  await folder('Plans');
  await folder('Archive 2025');

  // Filled: opened with Enter, and a file chosen from + New.
  await page.keyboard.press('ArrowDown');
  await expect(rowOf(page, 'Plans')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible();
  await fresh.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Enter')]);
  await chooser.setFiles([textFile('Budget.txt', 'text/plain', `budget ${world.suffix}`)]);
  await expect(rowOf(page, 'Budget.txt')).toBeVisible();

  // Renamed: the ending is not marked, so typing keeps it.
  await rowOf(page, 'Budget.txt').focus();
  await page.keyboard.press('F2');
  await page.keyboard.type('Costs');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Costs.txt')).toBeFocused();
  await expect(rowOf(page, 'Budget.txt')).toHaveCount(0);

  // Moved: from the row's menu, with the picker, then put back.
  await page.goto(at(world));
  await rowOf(page, 'Plans').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Actions for Plans' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('m');
  await page.keyboard.press('Enter');
  const picker = page.getByRole('dialog', { name: 'Move “Plans”' });
  await picker.getByRole('searchbox').or(picker.getByRole('textbox')).first().focus();
  await page.keyboard.type('Archive');
  await picker.getByRole('button', { name: /Archive 2025/ }).first().press('Enter');
  await picker.getByRole('button', { name: 'Move here' }).press('Enter');
  await expect(toast(page)).toContainText('Moved “Plans” to Archive 2025');
  await expect(rowOf(page, 'Plans')).toHaveCount(0);
  await rowOf(page, 'Archive 2025').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(rowOf(page, 'Plans')).toBeVisible();

  // Deleted with what is in it, which is said first; the focus goes to a neighbour.
  await rowOf(page, 'Plans').focus();
  await page.keyboard.press('Delete');
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('Delete “Plans” and the item inside?');
  await ask.getByRole('button', { name: 'Delete' }).press('Enter');
  await expect(rowOf(page, 'Plans')).toHaveCount(0);
  await expect(rowOf(page, 'Archive 2025')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(rowOf(page, 'Plans')).toBeVisible();
  await rowOf(page, 'Plans').focus();
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Costs.txt')).toBeVisible();
});

test('several rows are chosen with Shift, Ctrl and the box, and act together', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  for (const name of ['A.txt', 'B.txt', 'C.txt', 'D.txt']) await uploadViaApi(request, world, world.owner, textFile(name, 'text/plain', `${name} ${world.suffix}`));
  await makeFolder(request, world, 'Box');
  const page = await openAs(browser, world, world.owner);
  await page.goto(at(world));
  await expect(rowsOf(page)).toHaveCount(5);

  // The part of a row that is not its name or a button chooses it.
  const bare = (name: string) => rowOf(page, name).getByRole('gridcell').nth(1);
  await bare('A.txt').click();
  await bare('C.txt').click({ modifiers: ['Shift'] });
  const bar = page.getByRole('toolbar', { name: 'Selected items' });
  await expect(bar).toContainText('3 selected');
  await bare('B.txt').click({ modifiers: ['ControlOrMeta'] });
  await expect(bar).toContainText('2 selected');
  await page.getByRole('checkbox', { name: 'Select D.txt' }).click();
  await expect(bar).toContainText('3 selected');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);

  // Dragged together into a folder.
  await bare('A.txt').click();
  await bare('B.txt').click({ modifiers: ['Shift'] });
  await rowOf(page, 'A.txt').dragTo(rowOf(page, 'Box'));
  await expect(toast(page)).toContainText('Moved 2 items to Box');
  await expect(rowsOf(page)).toHaveCount(3);
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await expect(rowsOf(page)).toHaveCount(5);

  // Downloaded together, as one zip.
  await page.keyboard.press('Escape');
  await bare('A.txt').click();
  await bare('B.txt').click({ modifiers: ['Shift'] });
  const [zip] = await Promise.all([page.waitForEvent('download'), bar.getByRole('button', { name: 'Download' }).click()]);
  expect(zip.suggestedFilename()).toMatch(/\.zip$/);

  // Sorted, and shown as cards, which stays for the next folder.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sort: Name' }).click();
  await page.getByRole('menuitemradio', { name: 'Name' }).click();
  await expect(rowsOf(page).first()).toHaveAccessibleName(/^Box,/);
  await expect(rowsOf(page).nth(1)).toHaveAccessibleName(/^D\.txt,/);
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Grid', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(rowsOf(page).nth(1)).toHaveAccessibleName(/^D\.txt,/);
});

test('a page with text shows its text, then what is in it; one with neither is an empty folder', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(at(world));
  await newPageHere(page, 'Handbook');
  await expect(page.getByText('This folder is empty. Drop files here, or use + New.')).toBeVisible();
  await typeAtEnd(page, 'Read this first.');
  await page.waitForTimeout(3_000);
  await page.reload();
  await expectConnected(page);
  // Text and nothing in it: just a page.
  await expect(page.getByText('Read this first.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Contents' })).toHaveCount(0);

  await chooseNew(page, 'Folder');
  await page.getByRole('textbox', { name: 'Name of the new folder' }).fill('Forms');
  await page.keyboard.press('Enter');
  await expect(rowOf(page, 'Forms')).toBeVisible();
  // A folder is a page like any other: the path leads back.
  await rowOf(page, 'Forms').getByRole('link', { name: 'Forms' }).click();
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Forms' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Handbook' }).click();
  await expect(page.getByText('Read this first.')).toBeVisible();
  await expect(rowOf(page, 'Forms')).toBeVisible();
});

test('someone who can only read sees what is there, and nothing that would change it', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vic Viewer', 'viewer');
  await makeFolder(request, world, 'Plans');
  const page = await openAs(browser, world, viewer);
  await page.goto(at(world));
  await expect(rowOf(page, 'Plans')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button', { name: 'New', exact: true })).toHaveCount(0);
  await expect(rowOf(page, 'Plans')).toHaveAttribute('draggable', 'false');
  await rowOf(page, 'Plans').focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('F2');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'New title' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Actions for Plans' }).click();
  await expect(page.getByRole('menuitem')).toHaveText([/^Open/, /^Download/, /^Copy link/, /^Details/]);
});

test('on a phone a tap opens, a hold chooses, and the menu comes from the bottom', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await makeFolder(request, world, 'Plans');
  await makeFolder(request, world, 'Notes');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addInitScript((s) => localStorage.setItem('kinote.session', JSON.stringify(s)), {
    token: world.owner.token,
    user: world.owner.user,
    tenantId: world.tenantId,
    tenantSlug: world.slug,
  });
  const page = await context.newPage();
  await page.goto(at(world));
  await expect(rowsOf(page)).toHaveCount(2);
  // Nothing is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await rowOf(page, 'Notes').dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 100, clientY: 300 });
  await expect(page.getByRole('toolbar', { name: 'Selected items' })).toContainText('1 selected');
  await rowOf(page, 'Notes').dispatchEvent('pointerup', { pointerType: 'touch' });
  // While something is chosen, a tap chooses more.
  await rowOf(page, 'Plans').getByRole('link', { name: 'Plans' }).tap();
  await expect(page.getByRole('toolbar', { name: 'Selected items' })).toContainText('2 selected');
  await page.getByRole('button', { name: 'Clear the selection' }).tap();

  await page.getByRole('button', { name: 'Actions for Plans' }).tap();
  const sheet = page.getByRole('menu', { name: 'Plans' });
  await expect.poll(async () => {
    const box = await sheet.boundingBox();
    return box && [Math.round(box.width), Math.round(box.y + box.height)];
  }).toEqual([390, 844]);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  await rowOf(page, 'Plans').tap();
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Plans' })).toBeVisible();
});
