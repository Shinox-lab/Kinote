import { expect, test, type Page } from '@playwright/test';
import { addMember, call, createPageInSpace, dropFiles, editorOf, openAs, runPageAction, seedWorld, typeAtEnd } from './support.js';

const messages = (page: Page) => page.getByRole('region', { name: 'Messages' });
const question = (page: Page) => page.getByRole('dialog', { name: 'Leave without saving?' });

test('an archived space comes back from the list of spaces', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  await call(request, `/spaces/${world.spaceId}/archive`, { account: world.owner, tenantId: world.tenantId, method: 'POST' });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/admin/spaces`);
  await page.getByRole('list', { name: 'Spaces' }).getByRole('button', { name: /^Docs/ }).click();
  const pane = page.getByRole('region', { name: 'Settings for Docs' });
  await expect(pane).toContainText('Address /docs');
  await pane.getByRole('button', { name: 'Restore space' }).click();
  await expect(messages(page)).toContainText('Docs is back');
  await expect(pane.getByLabel('Name')).toHaveValue('Docs');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(page.getByRole('complementary', { name: 'Sidebar' }).getByRole('link', { name: 'Docs' })).toBeVisible();
});

test('settings: a switch saves at once and says so; leaving with an unsaved name asks, whichever way one leaves', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1300, height: 900 });
  await page.goto(`/w/${world.slug}/admin/spaces`);
  const list = page.getByRole('list', { name: 'Spaces' });
  await list.getByRole('button', { name: /^Docs/ }).click();
  const pane = page.getByRole('region', { name: 'Settings for Docs' });
  await pane.getByLabel('Changes need review').click();
  await expect(messages(page)).toContainText('Saved');
  await page.reload();
  await list.getByRole('button', { name: /^Docs/ }).click();
  await expect(pane.getByLabel('Changes need review')).toBeChecked();

  const name = pane.getByLabel('Name');
  await name.fill('Documents');
  const stay = async () => {
    await expect(question(page)).toBeVisible();
    await question(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(question(page)).toHaveCount(0);
    await expect(name).toHaveValue('Documents');
  };
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Members' }).click();
  await stay();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await stay();
  await name.press('Escape');
  await stay();
  await page.mouse.click(20, 450);
  await stay();
  await page.getByRole('main').getByRole('button', { name: 'New space' }).click();
  await stay();

  await pane.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(messages(page)).toContainText('Saved');
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Members' }).click();
  await expect(page).toHaveURL(/admin\/members$/);
  await expect(question(page)).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Spaces' }).click();
  await list.getByRole('button', { name: /^Documents/ }).click();
  await page.getByRole('region', { name: 'Settings for Documents' }).getByLabel('Name').fill('Lost');
  await page.getByRole('main').getByRole('button', { name: 'New space' }).click();
  await question(page).getByRole('button', { name: 'Leave without saving' }).click();
  await expect(page.getByRole('heading', { name: 'Create a space' })).toBeVisible();
});

test('a person changes their name on the account screen', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto('/account');
  await page.getByLabel('Your name').fill('Olivia Holm');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('status')).toContainText('Saved');
  await page.goto(`/w/${world.slug}`);
  await expect(page.getByRole('heading', { name: 'Welcome back, Olivia' })).toBeVisible();
});

test('Capture takes chosen, dropped and pasted files, several at once; each other file is a capture of its own', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/capture`);
  const box = page.getByLabel('What do you want to file?');
  await box.fill('Two leases came in.');
  const text = (name: string) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`Words of ${name} ${world.suffix}`) });
  await page.getByLabel('Attach files').setInputFiles([text('One.txt'), { name: 'voice.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3') }]);
  await expect(page.getByRole('alert')).toContainText("voice.mp3: Audio and video can't be read yet.");
  await dropFiles(page, box, [{ name: 'Two.txt', type: 'text/plain', text: `Words of Two ${world.suffix}` }]);
  await box.evaluate((el, body) => {
    const data = new DataTransfer();
    data.items.add(new File([body], 'Three.txt', { type: 'text/plain' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, `Words of Three ${world.suffix}`);
  await expect(page.getByRole('list', { name: 'Files to capture' }).getByRole('listitem')).toHaveCount(3);
  await page.getByRole('button', { name: 'Remove Two.txt' }).click();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('list', { name: 'Files to capture' })).toHaveCount(0);
  const captures = await call<{ file: { name: string } | null }[]>(request, '/captures', { account: world.owner, tenantId: world.tenantId });
  expect(captures.map((c) => c.file?.name).sort()).toEqual(['One.txt', 'Three.txt']);
});

test('a comment is started from the panel, on the line the cursor is in or the words selected', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vera Viewer', 'viewer');
  const page = await openAs(browser, world, world.owner);
  await page.setViewportSize({ width: 1400, height: 900 });
  const id = await createPageInSpace(page, world, 'Opening hours');
  await typeAtEnd(page, 'Lights on at nine.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Door at ten.');
  await runPageAction(page, 'Comments');
  await page.getByRole('button', { name: 'Add a comment' }).click();
  await page.keyboard.type('Even on Sundays?');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(editorOf(page).locator('.bn-thread-mark')).toHaveText('Door at ten.');
  await expect(page.getByRole('region', { name: 'Comments' })).toContainText('Even on Sundays?');

  // On a phone the panel fills the screen: it makes way for the comment.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Add a comment' }).click();
  await expect(page.getByRole('dialog', { name: 'About Opening hours' })).toHaveCount(0);

  const reader = await openAs(browser, world, viewer);
  await reader.goto(`/w/${world.slug}/p/${id}`);
  await runPageAction(reader, 'Comments');
  await expect(reader.getByRole('region', { name: 'Comments' })).toContainText('Even on Sundays?');
  await expect(reader.getByRole('button', { name: 'Add a comment' })).toHaveCount(0);
});

test('"Create an account" is offered only where it works', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  let mode = 'invite';
  await page.route('**/api/v1/auth/config', (route) => route.fulfill({ json: { signUpMode: mode, emailEnabled: false } }));
  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  const create = page.getByRole('link', { name: 'Create an account' });
  await expect(create).toHaveCount(0);
  await page.goto('/sign-in?redirect=%2Faccept-invite%2Fabc');
  await expect(create).toBeVisible();
  mode = 'closed';
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(create).toHaveCount(0);
  mode = 'open';
  await page.goto('/sign-in');
  await expect(create).toBeVisible();
});
