import { expect, test, type Page } from '@playwright/test';
import { addMember, call, createPageInSpace, editorOf, expectConnected, openAs, rowOf, seedWorld, treeLink, uploadViaApi } from './support.js';

/** A paste of real File objects from the desktop, as the browser sees it. */
async function pasteFiles(
  page: Page,
  files: { name: string; mimeType: string; text: string }[],
  target = '.bn-editor'
): Promise<void> {
  await page.evaluate(
    ({ items, target }) => {
      const data = new DataTransfer();
      for (const item of items) data.items.add(new File([item.text], item.name, { type: item.mimeType }));
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      (document.querySelector(target) as HTMLElement).dispatchEvent(event);
    },
    { items: files, target }
  );
}

/** Drops a file at a point in the editor, as the browser reports a real drag. */
async function dropFile(
  page: Page,
  at: { x: number; y: number },
  file: { name: string; mimeType: string; text: string }
): Promise<void> {
  await page.evaluate(
    ({ x, y, item }) => {
      const data = new DataTransfer();
      data.items.add(new File([item.text], item.name, { type: item.mimeType }));
      const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientX: x, clientY: y });
      (document.querySelector('.bn-editor') as HTMLElement).dispatchEvent(event);
    },
    { ...at, item: file }
  );
}

/** A file's card in the page's text. */
const cardOf = (page: Page, name: string) => page.locator('[data-file-embed]').filter({ hasText: name });

test('a pasted text file becomes a file under the page; its preview is shown when asked for, and kept with the page', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  const pageId = await createPageInSpace(page, world, 'Paste target');

  await editorOf(page).click();
  await pasteFiles(page, [
    { name: 'Pasted notes.txt', mimeType: 'text/plain', text: `hello from paste ${world.suffix}` },
    { name: 'Second notes.txt', mimeType: 'text/plain', text: `second from paste ${world.suffix}` },
  ]);

  const embed = editorOf(page).getByRole('link', { name: /Pasted notes\.txt/ });
  await expect(embed).toBeVisible();
  await expect(editorOf(page).getByRole('link', { name: /Second notes\.txt/ })).toBeVisible();
  await cardOf(page, 'Pasted notes.txt').getByRole('button', { name: 'Show preview' }).click();
  await expect(editorOf(page).getByText(`hello from paste ${world.suffix}`)).toBeVisible();
  await expect(cardOf(page, 'Second notes.txt').getByRole('button', { name: 'Show preview' })).toBeVisible();
  await expect(page.getByText(`second from paste ${world.suffix}`)).toHaveCount(0);

  await embed.click();
  await expect(page.getByRole('dialog', { name: 'Preview of Pasted notes.txt' })).toContainText(`hello from paste ${world.suffix}`);
  const fileId = new URL(page.url()).searchParams.get('preview')!;
  // Long enough for the page to have been stored.
  await page.waitForTimeout(1500);

  // A proper Kinote file: it is filed under the page that pasted it.
  const file = await call<{ parentId: string | null }>(request, `/files/${fileId}`, {
    account: world.owner,
    tenantId: world.tenantId,
  });
  expect(file.parentId).toBe(pageId);

  // The embed lives in the page's Yjs document, preview included.
  await page.goto(`/w/${world.slug}/p/${pageId}`);
  await expect(page.getByText(`hello from paste ${world.suffix}`)).toBeVisible();
  await expect(page.getByText(`second from paste ${world.suffix}`)).toHaveCount(0);
  await expect(editorOf(page).getByRole('link', { name: /Pasted notes\.txt/ })).toBeVisible();
  await expect(editorOf(page).getByRole('link', { name: /Second notes\.txt/ })).toBeVisible();
});

test('a file pasted with focus on a tree row goes under that row’s folder', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const bytes = `tree paste ${world.suffix}`;
  // The same bytes already sit at the space root; an explicit tree-row paste must still make a copy under the page.
  await uploadViaApi(request, world, world.owner, {
    name: 'Tree notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(bytes),
  });
  const page = await openAs(browser, world, world.owner, { sidebarFiles: true });
  const pageId = await createPageInSpace(page, world, 'Paste in tree');

  const treeNodes = async () =>
    (
      await call<{ nodes: { id: string; title: string; parentId: string | null }[] }>(
        request,
        `/spaces/${world.spaceId}/tree`,
        { account: world.owner, tenantId: world.tenantId }
      )
    ).nodes;

  // Focus on the page row: the pasted file goes under that page. The event is dispatched on
  // the body, as Firefox reports it, while the row is what has focus.
  const pageRow = treeLink(page, 'Paste in tree');
  await pageRow.click();
  await pageRow.focus();
  await pasteFiles(page, [{ name: 'Tree notes.txt', mimeType: 'text/plain', text: bytes }], 'body');
  // The tree cache lives for five seconds; poll until the copy lands instead of racing the upload.
  await expect
    .poll(async () => (await treeNodes()).filter((n) => n.title === 'Tree notes.txt').map((n) => n.parentId))
    .toEqual(expect.arrayContaining([null, pageId]));

  // Focus on the file row: the file has no children, so the paste goes to its folder.
  await page.getByRole('button', { name: 'Expand Paste in tree' }).click();
  const fileRow = pageRow
    .locator('xpath=ancestor::li[1]')
    .getByRole('link', { name: /^Tree notes\.txt(?:\s|$)/ })
    .first();
  await fileRow.click();
  await fileRow.focus();
  await pasteFiles(page, [{ name: 'Sibling notes.txt', mimeType: 'text/plain', text: `sibling paste ${world.suffix}` }], ':focus');
  await expect
    .poll(async () => (await treeNodes()).find((n) => n.title === 'Sibling notes.txt')?.parentId)
    .toBe(pageId);
});

test('a dropped file lands at the drop point', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Drop target');

  await editorOf(page).click();
  await page.keyboard.type('Drop here');
  const box = await page.getByText('Drop here').boundingBox();
  expect(box).not.toBeNull();
  await dropFile(
    page,
    { x: box!.x + box!.width / 2, y: box!.y + box!.height * 0.75 },
    { name: 'Dropped notes.txt', mimeType: 'text/plain', text: `dropped preview ${world.suffix}` }
  );

  await expect(editorOf(page).getByRole('link', { name: /Dropped notes\.txt/ })).toBeVisible();
  await cardOf(page, 'Dropped notes.txt').getByRole('button', { name: 'Show preview' }).click();
  await expect(page.getByText(`dropped preview ${world.suffix}`)).toBeVisible();
  await expect(page.getByText('Drop here')).toBeVisible();

  // Who only reads opens it on their own screen.
  const viewer = await addMember(request, world, 'Vera Viewer', 'viewer');
  await cardOf(page, 'Dropped notes.txt').getByRole('button', { name: 'Hide preview' }).click();
  await page.waitForTimeout(1500);
  const reader = await openAs(browser, world, viewer);
  await reader.goto(page.url());
  await cardOf(reader, 'Dropped notes.txt').getByRole('button', { name: 'Show preview' }).click();
  await expect(reader.getByText(`dropped preview ${world.suffix}`)).toBeVisible();
  await expect(cardOf(reader, 'Dropped notes.txt').getByRole('button', { name: 'File Dropped notes.txt' })).toHaveCount(0);
  await expect(page.getByText(`dropped preview ${world.suffix}`)).toHaveCount(0);
});

test('a file a page shows: deleting it names the page, the page says it is in Trash, and it comes back from there', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vera Viewer', 'viewer');
  const page = await openAs(browser, world, world.owner);
  const pageId = await createPageInSpace(page, world, 'Opening hours');
  await expectConnected(page);
  await editorOf(page).click();
  await pasteFiles(page, [{ name: 'Hours.txt', mimeType: 'text/plain', text: `Open from nine ${world.suffix}` }]);
  await expect(editorOf(page).getByRole('link', { name: /Hours\.txt/ })).toBeVisible();
  // Long enough for the page to have been stored.
  await page.waitForTimeout(1500);

  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  await rowOf(page, 'Opening hours').getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(pageId));
  const row = rowOf(page, 'Hours.txt');
  await expect(row).toContainText('In text');
  await row.getByRole('button', { name: 'Actions for Hours.txt' }).click();
  await page.getByRole('menuitem', { name: 'Details' }).click();
  const details = page.getByRole('complementary', { name: 'Details of Hours.txt' });
  await expect(details.getByRole('list', { name: 'Shown on' }).getByRole('link', { name: 'Opening hours' })).toBeVisible();
  await page.keyboard.press('Escape');

  await row.getByRole('button', { name: 'Actions for Hours.txt' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('It is shown on “Opening hours”.');
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toHaveCount(0);
  await expect(editorOf(page)).toContainText('This file is in Trash');

  const reader = await openAs(browser, world, viewer);
  await reader.goto(`/w/${world.slug}/p/${pageId}`);
  await expect(reader.locator('.bn-editor')).toContainText('This file is in Trash');
  await expect(reader.getByRole('button', { name: 'Restore' })).toHaveCount(0);

  await editorOf(page).getByRole('button', { name: 'Restore' }).click();
  await expect(editorOf(page).getByRole('link', { name: /Hours\.txt/ })).toBeVisible();
  await expect(rowOf(page, 'Hours.txt')).toBeVisible();
});
