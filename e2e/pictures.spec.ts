import { expect, test, type Page } from '@playwright/test';
import { docxWithPicture } from './fixtures.js';
import { addMember, createPageInSpace, editorOf, expectConnected, openAs, pngFile, rowOf, seedWorld, textFile, typeAtEnd, uploadViaApi, type TestFile } from './support.js';

/** A paste as a program put it on the clipboard: words in some forms, and files. */
async function paste(page: Page, words: Record<string, string>, files: TestFile[] = []) {
  await page.evaluate(
    ({ words, files }) => {
      const data = new DataTransfer();
      for (const [type, text] of Object.entries(words)) data.setData(type, text);
      for (const f of files) data.items.add(new File([Uint8Array.from(atob(f.bytes), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      document.querySelector('.bn-editor')!.dispatchEvent(event);
    },
    { words, files: files.map((f) => ({ name: f.name, type: f.mimeType, bytes: f.buffer.toString('base64') })) }
  );
}
const pictures = (page: Page) => page.locator('[data-picture]');
const image = (page: Page, name: string | RegExp) => pictures(page).getByRole('img', { name });
/** How much of the text's width the picture takes, in percent. */
const share = (page: Page) => pictures(page).first().evaluate((el) => Math.round(((el as HTMLElement).offsetWidth / el.parentElement!.clientWidth) * 100));
async function fromMenu(page: Page, name: string, item: string) {
  await pictures(page).first().hover();
  await page.getByRole('button', { name: `Picture ${name}` }).click();
  await page.getByRole(/^(Small|Medium|Full|Its own size|Left|Centre|Right)$/.test(item) ? 'menuitemradio' : 'menuitem', { name: item, exact: true }).click();
}
/** From where the writing goes on. */
async function slash(page: Page, query: string, item: string) {
  await page.keyboard.type(`/${query}`);
  await page.getByRole('option', { name: new RegExp(`^${item}`) }).click();
}

test('a picture is sized, placed, named and replaced where it stands, and a reader sees it so', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vera Viewer', 'viewer');
  const page = await openAs(browser, world, world.owner);
  const pageId = await createPageInSpace(page, world, 'Front desk');
  await expectConnected(page);
  await editorOf(page).click();
  await paste(page, {}, [pngFile('desk.png', 900, 600)]);
  await expect(image(page, 'desk.png')).toBeVisible();
  // It is only the picture: no card, no file name beside it.
  await expect(editorOf(page)).not.toContainText('desk.png');

  await fromMenu(page, 'desk.png', 'Medium');
  await expect.poll(() => share(page)).toBe(60);
  await fromMenu(page, 'desk.png', 'Centre');
  await expect(pictures(page).locator('xpath=..')).toHaveCSS('justify-content', 'center');

  // Chosen with a click, the arrows size it; one Undo takes back one step.
  await image(page, 'desk.png').click();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => share(page)).toBe(65);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => share(page)).toBe(60);

  // Its right edge, dragged in by a tenth of the text: centred, it gives way on both sides.
  await fromMenu(page, 'desk.png', 'Medium');
  const column = (await pictures(page).locator('xpath=..').boundingBox())!;
  await pictures(page).hover();
  const edge = (await page.locator('[data-edge="right"]').boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - column.width * 0.05, edge.y + edge.height / 2, { steps: 4 });
  await page.mouse.move(edge.x + edge.width / 2 - column.width * 0.1, edge.y + edge.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => share(page)).toBeGreaterThanOrEqual(39);
  expect(await share(page)).toBeLessThanOrEqual(41);

  await fromMenu(page, 'desk.png', 'Add caption');
  await expect(page.getByLabel('Caption')).toBeFocused();
  await page.keyboard.type('The new desk');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Caption')).toHaveValue('The new desk');
  await expect(image(page, 'The new desk')).toBeVisible();

  await image(page, 'The new desk').dblclick();
  const large = page.getByRole('dialog', { name: 'Preview of desk.png' });
  await expect(large.getByRole('img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(large).toHaveCount(0);

  // Another picture in its place here; the old one stays in the contents.
  const choosing = page.waitForEvent('filechooser');
  await fromMenu(page, 'desk.png', 'Replace');
  await (await choosing).setFiles(pngFile('lobby.png', 600, 600, 90));
  await expect(page.getByRole('button', { name: 'Picture lobby.png' })).toHaveCount(1);
  await expect.poll(() => share(page)).toBeLessThanOrEqual(41);
  await expect(page.getByLabel('Caption')).toHaveValue('The new desk');
  await expect(rowOf(page, 'desk.png')).toBeVisible();
  await expect(rowOf(page, 'lobby.png')).toBeVisible();
  await page.waitForTimeout(1500);

  const reader = await openAs(browser, world, viewer);
  await reader.goto(`/w/${world.slug}/p/${pageId}`);
  await expect(pictures(reader).getByAltText('The new desk')).toBeVisible();
  await expect(reader.locator('figcaption')).toHaveText('The new desk');
  expect(await share(reader)).toBeLessThanOrEqual(41);
  await expect(reader.getByRole('button', { name: 'Picture lobby.png' })).toHaveCount(0);
  await reader.getByRole('button', { name: 'Open lobby.png' }).click();
  await expect(reader.getByRole('dialog', { name: 'Preview of lobby.png' }).getByRole('img')).toBeVisible();

  await fromMenu(page, 'lobby.png', 'Remove from text');
  await expect(pictures(page)).toHaveCount(0);
  await expect(rowOf(page, 'lobby.png')).toBeVisible();
});

test('the / menu takes a picture from the device or from Kinote, and never a web address', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await uploadViaApi(request, world, world.owner, pngFile('Floor plan.png', 300, 200));
  await uploadViaApi(request, world, world.owner, textFile('Floor rules.txt', 'text/plain', `Shoes off ${world.suffix}`));
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Tour');
  await expectConnected(page);

  await typeAtEnd(page, '/image');
  await expect(page.getByRole('option')).toHaveCount(2);
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('option', { name: /^Upload a picture/ }).click();
  await (await choosing).setFiles([pngFile('one.png', 40, 40), pngFile('two.png', 40, 40, 80)]);
  await expect(image(page, 'one.png')).toBeVisible();
  await expect(image(page, 'two.png')).toBeVisible();

  await slash(page, 'picture', 'Picture from Kinote');
  const picker = page.getByRole('dialog', { name: 'Choose a picture from Kinote' });
  await picker.getByRole('searchbox').fill('floor');
  await expect(picker.getByRole('list', { name: 'Found' }).getByRole('button')).toHaveText([/Floor plan\.png/]);
  await picker.getByRole('button', { name: /Floor plan/ }).click();
  await expect(image(page, 'Floor plan.png')).toBeVisible();

  await slash(page, 'file', 'File from Kinote');
  await page.getByRole('dialog', { name: 'Choose a file from Kinote' }).getByRole('button', { name: /Floor rules/ }).click();
  await expect(editorOf(page).getByRole('link', { name: /Floor rules\.txt/ })).toBeVisible();
});

test('what is pasted is what was meant: words from Word and Excel, the picture from a browser, no picture from the web', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Notes');
  await expectConnected(page);
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('elsewhere.test')) asked.push(r.url());
  });
  await editorOf(page).click();
  await paste(page, { 'text/plain': 'Rent is due', 'text/html': '<html><body><p>Rent is <b>due</b></p></body></html>' }, [pngFile('image.png', 50, 50)]);
  await expect(editorOf(page)).toContainText('Rent is due');
  await expect(page.locator('[data-file-embed]')).toHaveCount(0);

  await page.keyboard.press('Enter');
  await paste(page, { 'text/html': '<p>Open<img src="https://elsewhere.test/a.png"> daily</p><img src="https://elsewhere.test/b.png"><p>until six</p>', 'text/plain': 'Open daily until six' });
  await expect(editorOf(page)).toContainText('until six');
  await expect(editorOf(page)).toContainText('Open daily');
  await expect(editorOf(page).locator('[data-content-type="image"]')).toHaveCount(0);

  await page.keyboard.press('Enter');
  await paste(page, { 'text/html': '<img src="https://elsewhere.test/c.png" alt="A cat">' }, [pngFile('image.png', 60, 60, 50)]);
  await expect(image(page, /^Picture .*\.png$/)).toBeVisible();
  expect(asked).toEqual([]);
});

test('on a phone the picture fits, and its menu does the sizing', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  const pageId = await createPageInSpace(page, world, 'Front desk');
  await expectConnected(page);
  await editorOf(page).click();
  await paste(page, {}, [pngFile('desk.png', 1200, 500)]);
  await expect(image(page, 'desk.png')).toBeVisible();
  await page.waitForTimeout(1500);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/w/${world.slug}/p/${pageId}`);
  await expect(image(page, 'desk.png')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Picture desk.png' }).click();
  await page.getByRole('menuitemradio', { name: 'Small' }).click();
  await expect.poll(() => share(page)).toBe(33);
});

test('the grid shows small pictures, and a picture shows its small one until the whole one is there', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await uploadViaApi(request, world, world.owner, pngFile('desk.png', 900, 600));
  await uploadViaApi(request, world, world.owner, textFile('notes.txt', 'text/plain', 'words'));
  const page = await openAs(browser, world, world.owner);
  // The whole picture is held back, so what shows before it can be seen.
  let give = () => {};
  const held = new Promise<void>((r) => (give = r));
  await page.route(/\/versions\/[^/]+\/file/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  await page.getByRole('button', { name: 'Grid' }).click();
  const small = rowOf(page, 'desk.png').locator('img');
  await expect(small).toBeVisible();
  const width = (img: ReturnType<Page['locator']>) => img.evaluate((el) => (el as HTMLImageElement).naturalWidth);
  expect(await width(small)).toBeLessThan(900);
  await expect(rowOf(page, 'notes.txt').locator('img')).toHaveCount(0);

  await rowOf(page, 'desk.png').dblclick();
  const shown = page.getByRole('dialog', { name: 'Preview of desk.png' }).locator('img').filter({ visible: true });
  await expect(shown).toBeVisible();
  expect(await width(shown)).toBeLessThan(900);
  give();
  await expect.poll(() => width(shown)).toBe(900);
});

test('a preview shows the pictures inside a Word file, and the ones a Markdown file names in its folder; none from the web', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const up = (file: TestFile) => uploadViaApi(request, world, world.owner, file);
  const word = await up(docxWithPicture('Tour.docx', world.suffix, 'The way in', { alt: 'Front door', png: pngFile('x.png', 200, 100).buffer }));
  await up(pngFile('Front desk.png', 300, 200, 60));
  const guide = await up(
    textFile('Guide.md', 'text/markdown', ['# Guide', '![The desk](images/Front%20desk.png)', '![A map](https://pictures.example/map.png)', '![Plan](plan.png)', `End ${world.suffix}`].join('\n\n'))
  );
  const page = await openAs(browser, world, world.owner);
  const outside: string[] = [];
  page.on('request', (r) => r.url().includes('pictures.example') && outside.push(r.url()));
  const preview = page.getByRole('region', { name: 'Preview' });
  const width = (name: string) => preview.getByRole('img', { name }).evaluate((el) => (el as HTMLImageElement).naturalWidth);

  await page.goto(`/w/${world.slug}/f/${word}`);
  await expect(preview).toContainText('The way in');
  await expect.poll(() => width('Front door')).toBe(200);

  await page.goto(`/w/${world.slug}/f/${guide}`);
  await expect.poll(() => width('The desk')).toBe(300);
  await expect(preview).toContainText('Picture from the web, not shown: A map');
  await expect(preview).toContainText('Picture not found in this folder: plan.png');
  await expect(preview.locator('img')).toHaveCount(1);
  expect(outside).toEqual([]);
});
