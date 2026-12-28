import { expect, test } from '@playwright/test';
import { call, chooseNew, openAs, rowOf, seedWorld, sidebar, textFile, uploadViaApi } from './support.js';

test('what has no place yet waits on Home: one is placed, others are placed or deleted together, and the word Inbox is nowhere', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const as = { account: world.owner, tenantId: world.tenantId };
  const inbox = (await call<{ id: string; kind: string; slug: string }[]>(request, '/spaces', as)).find((s) => s.kind === 'inbox')!;
  for (const n of ['One', 'Two', 'Three', 'Four']) await uploadViaApi(request, world, world.owner, textFile(`${n}.txt`, 'text/plain', `${n} ${world.suffix}`), { spaceId: inbox.id });
  const forms = await call<{ id: string }>(request, '/pages', { ...as, method: 'POST', data: { space_id: world.spaceId, title: 'Forms', slug: 'forms', parent_id: null } });

  const page = await openAs(browser, world, world.owner);
  // Its own address goes to Home.
  await page.goto(`/w/${world.slug}/s/${inbox.slug}`);
  await page.waitForURL(new RegExp(`/w/${world.slug}$`));
  const waiting = page.getByRole('region', { name: 'Needs a place' });
  await expect(waiting.getByRole('listitem')).toHaveCount(4);
  await expect(sidebar(page).getByRole('link', { name: /^Home/ })).toContainText('4');

  // One of them.
  await waiting.getByRole('button', { name: 'Choose a place for One.txt' }).click();
  const picker = page.getByRole('dialog', { name: 'Move “One.txt”' });
  await expect(picker).not.toContainText('Inbox');
  await picker.getByRole('button', { name: /^Docs/ }).click();
  await picker.getByRole('button', { name: /^Forms/ }).click();
  await picker.getByRole('button', { name: 'Move here' }).click();
  await expect(waiting.getByRole('listitem')).toHaveCount(3);

  // Two at once, then the last goes to Trash and comes back.
  await waiting.getByLabel('Select Two.txt').check();
  await waiting.getByLabel('Select Three.txt').check();
  await waiting.getByRole('toolbar', { name: 'Selected items' }).getByRole('button', { name: 'Choose a place' }).click();
  // The last place used is offered first.
  await page.getByRole('dialog').getByRole('list', { name: 'Recent' }).getByRole('button', { name: /Forms/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Move here' }).click();
  await expect(waiting.getByRole('listitem')).toHaveCount(1);
  await waiting.getByRole('button', { name: 'Delete Four.txt' }).click();
  await expect(waiting).toHaveCount(0);
  await page.getByRole('region', { name: 'Messages' }).getByRole('button', { name: 'Undo' }).click();
  await expect(waiting.getByRole('listitem')).toHaveCount(1);

  await page.goto(`/w/${world.slug}/p/${forms.id}`);
  for (const n of ['One', 'Two', 'Three']) await expect(rowOf(page, `${n}.txt`)).toBeVisible();

  // The word is on none of the screens a person goes through.
  for (const path of ['', '/search?q=One', '/reviews', '/capture', '/trash', '/notifications', '/admin/spaces', '/admin/sources', `/s/${world.spaceSlug}`]) {
    await page.goto(`/w/${world.slug}${path}`);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByText('Loading…')).toHaveCount(0);
    await expect(page.locator('body'), path).not.toContainText(/\binbox\b/i);
  }
});

test('+ New on Home asks where a page goes, with the place used last first', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}`);
  await expect(page.getByRole('region', { name: 'Needs a place' })).toHaveCount(0);
  await chooseNew(page, 'Page');
  const picker = page.getByRole('dialog', { name: 'Where should the new page go?' });
  await picker.getByRole('button', { name: /^Docs/ }).click();
  await picker.getByRole('button', { name: 'Make it here' }).click();
  await page.waitForURL(/\/p\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel('New title')).toHaveValue('Untitled');
  await page.getByLabel('New title').fill('Opening hours');
  await page.keyboard.press('Enter');
  await page.goto(`/w/${world.slug}/s/${world.spaceSlug}`);
  await expect(rowOf(page, 'Opening hours')).toBeVisible();
});
