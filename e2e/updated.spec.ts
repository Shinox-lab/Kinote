import { expect, test, type WebSocketRoute } from '@playwright/test';
import { addMember, call, createPageInSpace, editorOf, expectConnected, openAs, seedWorld, typeAtEnd } from './support.js';

/** Kinote is released while someone has a page open: their tab does not know the new page format. */
test('a tab from before an update says so, keeps what was typed, and lets it be copied', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const viewer = await addMember(request, world, 'Vera', 'viewer');
  const page = await openAs(browser, world, world.owner);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // The live-editing connection, which this test can cut.
  let down = false;
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/collab/, (ws) => {
    if (down) return void ws.close();
    ws.connectToServer();
    sockets.push(ws);
  });
  const pageId = await createPageInSpace(page, world, 'Opening hours');
  await expectConnected(page);
  // What the tab was built for goes with the connection: a server that wants more lets it read only.
  expect(sockets.length).toBeGreaterThan(0);
  for (const ws of sockets) expect(new URL(ws.url()).searchParams.get('format')).toMatch(/^[1-9]\d*$/);
  await typeAtEnd(page, 'Open from nine.');
  await expect(page.getByText('Kinote was updated')).toHaveCount(0);
  // Long enough for the server to have stored it.
  await page.waitForTimeout(1500);

  // The new server gives this tab a token to read with only.
  await page.route(`**/api/v1/pages/${pageId}/collab-token`, async (route) => {
    const token = await call<Record<string, unknown>>(request, `/pages/${pageId}/collab-token`, { account: viewer, tenantId: world.tenantId, method: 'POST' });
    await route.fulfill({ json: { ...token, access: 'read', outdated: true } });
  });
  down = true;
  for (const ws of sockets) await ws.close();
  await expect(page.getByRole('status', { name: 'Presence: connected' })).toHaveCount(0);
  await typeAtEnd(page, ' Closed on Sunday.');
  down = false;

  const note = page.getByRole('alert').filter({ hasText: 'Kinote was updated. Reload to go on editing.' });
  await expect(note).toBeVisible({ timeout: 30_000 });
  await expect(note).toContainText('What you typed in the last moments is not saved yet.');
  await expect(editorOf(page)).toContainText('Closed on Sunday.');
  await expect(editorOf(page)).toHaveAttribute('contenteditable', 'false');
  await note.getByRole('button', { name: "Copy the page's text" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/Open from nine\.\n Closed on Sunday\./);

  await page.unroute(`**/api/v1/pages/${pageId}/collab-token`);
  await note.getByRole('button', { name: 'Reload' }).click();
  await expectConnected(page);
  await expect(editorOf(page)).toContainText('Open from nine.');
  await expect(editorOf(page)).toHaveAttribute('contenteditable', 'true');
  await expect(note).toHaveCount(0);
});
