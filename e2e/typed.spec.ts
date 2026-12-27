import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { addMember, badgeOf, call, createPageInSpace, editorOf, expectConnected, openAs, runPageAction, seedWorld, typeAtEnd } from './support.js';

// What someone typed is never lost without a word, and a question is never behind something else.

type World = Awaited<ReturnType<typeof seedWorld>>;

/** The live-editing connection of a tab, which a test can cut and give back. */
async function wire(page: Page) {
  let down = false;
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/collab/, (ws) => {
    if (down) return void ws.close();
    ws.connectToServer();
    sockets.push(ws);
  });
  return {
    cut: async () => {
      down = true;
      for (const ws of sockets.splice(0)) await ws.close();
    },
    back: () => void (down = false),
  };
}
const textOf = (world: World, request: Parameters<typeof call>[0], id: string) => async () =>
  (await call<{ liveMarkdown: string }>(request, `/pages/${id}`, { account: world.owner, tenantId: world.tenantId })).liveMarkdown;

test('leaving a page asks while something typed has not reached the server, and only then', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  const line = await wire(page);
  const id = await createPageInSpace(page, world, 'On the train');
  await typeAtEnd(page, 'Before.');
  // On its way to the server: nobody is asked.
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${world.slug}/?$`));
  await expect.poll(textOf(world, request, id)).toContain('Before.');

  await page.goBack();
  await expectConnected(page);
  await line.cut();
  await expect(page.getByRole('status', { name: 'Presence: connected' })).toHaveCount(0);
  await typeAtEnd(page, ' In the tunnel.');
  // Its own panel does not leave it.
  await runPageAction(page, 'Details');
  await expect(page.getByRole('dialog', { name: 'Leave without saving?' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  const question = page.getByRole('dialog', { name: 'Leave without saving?' });
  await expect(question).toContainText('What you typed here has not reached Kinote yet.');
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(editorOf(page)).toContainText('In the tunnel.');
  line.back();
  await expectConnected(page);
  await expect.poll(textOf(world, request, id)).toContain('In the tunnel.');
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${world.slug}/?$`));
});

for (const beside of [false, true]) {
  test(`someone who may no longer write is told that what they typed is not saved${beside ? ', beside a list' : ''}`, async ({ browser, request }) => {
    const world = await seedWorld(request, { reviewRequired: false });
    const ed = await addMember(request, world, 'Ed Editor', 'editor');
    const { id } = await call<{ id: string }>(request, '/pages', {
      account: world.owner,
      tenantId: world.tenantId,
      method: 'POST',
      data: { space_id: world.spaceId, title: 'Rota', slug: `rota-${world.suffix}`, parent_id: null, markdown: 'Monday.' },
    });
    const page = await openAs(browser, world, ed);
    const line = await wire(page);
    await page.goto(beside ? `/w/${world.slug}/s/${world.spaceSlug}?peek=${id}` : `/w/${world.slug}/p/${id}`);
    await expect(editorOf(page)).toContainText('Monday.');
    await expect(editorOf(page)).toHaveAttribute('contenteditable', 'true');
    await line.cut();
    await expect(badgeOf(page)).toHaveText('Offline: your changes are kept here');
    await typeAtEnd(page, ' Tuesday.');
    // Meanwhile their access changes: the next connection may only read.
    await page.route(`**/api/v1/pages/${id}/collab-token`, async (route) => {
      const viewer = await addMember(request, world, 'Vera', 'viewer');
      await route.fulfill({ json: await call(request, `/pages/${id}/collab-token`, { account: viewer, tenantId: world.tenantId, method: 'POST' }) });
    });
    line.back();
    const note = page.getByRole('alert').filter({ hasText: 'You can no longer change this page.' });
    await expect(note).toContainText('What you typed in the last moments is not saved yet.', { timeout: 30_000 });
    await expect(note.getByRole('button', { name: "Copy the page's text" })).toBeVisible();
    await expect(badgeOf(page)).toHaveText('Not saved');
    await expect(editorOf(page)).toContainText('Tuesday.');
    expect(await textOf(world, request, id)()).not.toContain('Tuesday.');
  });
}

for (const width of [390, 1000]) {
  test(`at ${width} px the question before restoring a version is over the panel, and answers`, async ({ browser, request }) => {
    const world = await seedWorld(request, { reviewRequired: false });
    const as = { account: world.owner, tenantId: world.tenantId };
    const { id } = await call<{ id: string }>(request, '/pages', {
      ...as,
      method: 'POST',
      data: { space_id: world.spaceId, title: 'Rota', slug: `rota-${world.suffix}`, parent_id: null, markdown: 'First words.' },
    });
    await call(request, `/pages/${id}/snapshot`, { ...as, method: 'POST' });
    const page = await openAs(browser, world, world.owner);
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/w/${world.slug}/p/${id}`);
    await expect(editorOf(page)).toContainText('First words.');
    await typeAtEnd(page, ' Later words.');
    await expect.poll(textOf(world, request, id)).toContain('Later words.');
    await call(request, `/pages/${id}/snapshot`, { ...as, method: 'POST' });
    await runPageAction(page, 'History');
    await page.getByRole('button', { name: 'Restore version 1' }).click();
    const question = page.getByRole('dialog', { name: 'Restore version 1?' });
    await question.getByRole('button', { name: /^Restore/ }).click({ timeout: 5000 });
    await expect(question).toHaveCount(0);
    await expect.poll(textOf(world, request, id)).not.toContain('Later words.');
  });
}
