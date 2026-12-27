import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { addMember, call, createPageInSpace, dropFiles, openAs, seedWorld, textFile, treeLink, uploadPanel, uploadThroughMenu, uploadViaApi, type World } from './support.js';
import type { APIRequestContext, Page } from '@playwright/test';

type Node = { id: string; title: string; kind: string; parentId: string | null };
const nodes = async (request: APIRequestContext, world: World) =>
  (await call<{ nodes: Node[] }>(request, `/spaces/${world.spaceId}/tree`, { account: world.owner, tenantId: world.tenantId })).nodes;
const text = (name: string, body: string) => ({ name, type: 'text/plain', text: body });
const main = (page: Page) => page.getByRole('main');

test('files dropped on the screen go to the space it shows, on a sidebar row into that page, and a label says which', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  const folder = await createPageInSpace(page, world, 'Contracts');
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  await expect(treeLink(page, 'Contracts')).toBeVisible();

  await dropFiles(page, main(page).getByRole('heading', { level: 1 }), [text('Top.txt', `top ${world.suffix}`)], { release: false });
  await expect(page.getByText('Add to Docs', { exact: true })).toBeVisible();
  await dropFiles(page, treeLink(page, 'Contracts'), [text('Inside.txt', `inside ${world.suffix}`)], { release: false });
  await expect(page.getByText('Add to Contracts', { exact: true })).toBeVisible();
  await expect(page.getByText('Add to Docs', { exact: true })).toHaveCount(0);

  await dropFiles(page, main(page).getByRole('heading', { level: 1 }), [text('Top.txt', `top ${world.suffix}`)]);
  await dropFiles(page, treeLink(page, 'Contracts'), [text('Inside.txt', `inside ${world.suffix}`)]);
  await expect.poll(async () => (await nodes(request, world)).filter((n) => n.kind === 'file').map((n) => [n.title, n.parentId]).sort()).toEqual([
    ['Inside.txt', folder],
    ['Top.txt', null],
  ]);
  await expect(page.getByText(/^Add to /)).toHaveCount(0);
});

test('files dropped where no folder is shown ask for one: found by name, or made on the spot', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Contracts');
  await page.goto(`/w/${world.slug}/search`);
  const spot = main(page);
  await expect(spot).toBeVisible();

  await dropFiles(page, spot, [text('A.txt', `a ${world.suffix}`), text('B.txt', `b ${world.suffix}`)]);
  const where = page.getByRole('dialog', { name: 'Where should these 2 files go?' });
  await where.getByRole('searchbox', { name: 'Search for a folder' }).fill('contr');
  await where.getByRole('list', { name: 'Found' }).getByRole('button', { name: /Contracts/ }).click();
  await where.getByRole('button', { name: 'New folder here' }).click();
  await where.getByRole('textbox', { name: 'Name of the new folder' }).fill('2027');
  await where.getByRole('button', { name: 'Create' }).click();
  await expect(where.getByRole('navigation', { name: 'Where you are' })).toHaveText(/Docs.*Contracts.*2027/);
  await where.getByRole('button', { name: 'Upload here' }).click();
  await expect(uploadPanel(page)).toContainText('2 uploaded');
  const all = await nodes(request, world);
  const made = all.find((n) => n.title === '2027')!;
  expect(all.filter((n) => n.kind === 'file').map((n) => n.parentId)).toEqual([made.id, made.id]);

  // Next time that place is offered first; Escape uploads nothing.
  await dropFiles(page, spot, [text('C.txt', `c ${world.suffix}`)]);
  const again = page.getByRole('dialog', { name: 'Where should this file go?' });
  await expect(again.getByRole('list', { name: 'Recent' }).getByRole('button', { name: /2027/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(again).toHaveCount(0);
  expect((await nodes(request, world)).some((n) => n.title === 'C.txt')).toBe(false);
});

test('a name that is taken asks: keep both, replace, or skip, once for all when wished', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const ids = new Map<string, string>();
  for (const n of ['Menu', 'Prices', 'Hours']) ids.set(n, await uploadViaApi(request, world, world.owner, textFile(`${n}.txt`, 'text/plain', `${n} one ${world.suffix}`)));
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  const input = page.getByLabel('Choose files to upload to Docs');
  const send = (...names: string[]) => input.setInputFiles(names.map((n) => textFile(`${n}.txt`, 'text/plain', `${n} two ${world.suffix}`)));
  const titles = async () => (await nodes(request, world)).map((n) => n.title).sort();

  await send('Menu');
  await page.getByRole('dialog', { name: '“Menu.txt” is already here' }).getByRole('button', { name: 'Keep both' }).click();
  await expect.poll(titles).toEqual(['Hours.txt', 'Menu (2).txt', 'Menu.txt', 'Prices.txt']);

  await send('Prices', 'Hours');
  const dialog = page.getByRole('dialog', { name: '“Prices.txt” is already here' });
  await dialog.getByLabel('Do this for all 2').check();
  await dialog.getByRole('button', { name: 'Replace' }).click();
  await expect(uploadPanel(page)).toContainText('2 uploaded');
  expect(await titles()).toEqual(['Hours.txt', 'Menu (2).txt', 'Menu.txt', 'Prices.txt']);
  const versions = await call<unknown[]>(request, `/files/${ids.get('Prices')}/versions`, { account: world.owner, tenantId: world.tenantId });
  expect(versions).toHaveLength(2);
});

test('a folder is taken as it is, its folders made in Kinote', async ({ browser, request }, testInfo) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  await expect(page.getByLabel('Choose files to upload to Docs')).toBeAttached();
  const dir = path.join(testInfo.outputPath('folder'), 'Clinic');
  for (const name of ['Read me.txt', 'Forms/Intake.txt', 'Forms/Consent.txt', 'Photos/Notes.txt']) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), `${name} ${world.suffix}`);
  }
  await page.getByLabel('Upload a folder to Docs', { exact: true }).setInputFiles(dir);
  await expect(uploadPanel(page)).toContainText('4 uploaded');
  const all = await nodes(request, world);
  const where = (n: Node): string => (n.parentId ? `${where(all.find((p) => p.id === n.parentId)!)}/` : '') + n.title;
  expect(all.map(where).sort()).toEqual(['Clinic', 'Clinic/Forms', 'Clinic/Forms/Consent.txt', 'Clinic/Forms/Intake.txt', 'Clinic/Photos', 'Clinic/Photos/Notes.txt', 'Clinic/Read me.txt']);
});

test('a busy server is waited for, a file on its way can be cancelled, and leaving asks first', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  let busy = 1;
  await page.route('**/api/v1/files', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (busy-- > 0) return route.fulfill({ status: 429, headers: { 'retry-after': '1' }, json: { error: 'rate_limited' } });
    if (route.request().postData()?.includes('held')) await new Promise(() => undefined);
    return route.continue().catch(() => undefined);
  });
  await uploadThroughMenu(page, 'Docs', [textFile('Patient.txt', 'text/plain', `patient ${world.suffix}`)]);
  await expect(uploadPanel(page)).toContainText('Patient.txt uploaded');

  await uploadThroughMenu(page, 'Docs', ['One', 'Two', 'Three', 'Four'].map((n) => textFile(`${n}.txt`, 'text/plain', `held ${n} ${world.suffix}`)));
  const tray = uploadPanel(page);
  await tray.getByRole('button', { expanded: false }).click();
  // Three are on their way; the fourth waits and can be taken out of the line.
  await tray.getByRole('button', { name: 'Cancel Four.txt' }).click();
  await expect(tray.getByRole('listitem')).toHaveCount(3);
  let asked = false;
  page.on('dialog', (d) => {
    asked = d.type() === 'beforeunload';
    void d.accept();
  });
  await page.reload();
  expect(asked).toBe(true);
  expect((await nodes(request, world)).map((n) => n.title)).toEqual(['Patient.txt']);
});

test('someone who may only read is told so, and nothing is sent', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const reader = await addMember(request, world, 'Vera Viewer', 'viewer');
  const page = await openAs(browser, world, reader);
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  const spot = main(page).getByRole('heading', { level: 1 });
  await dropFiles(page, spot, [text('No.txt', 'no')], { release: false });
  await expect(page.getByText("You can't add files to Docs")).toBeVisible();
  await dropFiles(page, spot, [text('No.txt', 'no')]);
  await expect(uploadPanel(page)).toHaveCount(0);
  expect(await nodes(request, world)).toEqual([]);
});
