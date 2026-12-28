import { expect, test, type WebSocketRoute } from '@playwright/test';
import { addMember, approveAll, badgeOf, call, createPageInSpace, editorOf, expectConnected, openAs, runPageAction, seedWorld, typeAtEnd, uploadViaApi, fakePdf } from './support.js';

test('without review: Saving…, then Saved, and never a word about search; the changed blocks are coloured only beside their list', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Opening hours');
  const words: string[] = [];
  await page.exposeFunction('sayState', (word: string) => words.push(word));
  await page.evaluate(() => {
    const line = document.querySelector('[role="status"][aria-label^="Page status:"]')!;
    new MutationObserver(() => (window as unknown as { sayState(w: string): void }).sayState(line.textContent!)).observe(line, { childList: true, characterData: true, subtree: true });
  });
  await typeAtEnd(page, 'Open from nine.');
  await expect.poll(() => words).toContain('Saving…');
  await expect(badgeOf(page)).toHaveText('Saved');
  // Long enough for the server to have written it down and been asked again.
  await page.waitForTimeout(4000);
  await expect(badgeOf(page)).toHaveText('Saved');
  expect(new Set(words)).toEqual(new Set(['Saving…', 'Saved']));

  const block = page.locator('[data-node-type="blockContainer"] .bn-block-content').first();
  const plain = await block.evaluate((el) => getComputedStyle(el).backgroundColor);
  await runPageAction(page, 'History');
  await page.getByRole('tab', { name: 'Changes' }).click();
  await expect(page.getByRole('list', { name: 'Changed blocks' })).toContainText('Open from nine');
  await expect.poll(() => block.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(plain);
  await page.keyboard.press('Escape');
  await expect.poll(() => block.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(plain);

  await runPageAction(page, 'Update search now');
  await expect(page.getByRole('region', { name: 'Messages' })).toContainText('Search has it in a moment');
  await expect(badgeOf(page)).toHaveText('Saved');
});

test('with review: Draft, Waiting for review, Not approved with who and why, Approved; a reader hears of none of it', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: true });
  const editor = await addMember(request, world, 'Ed Editor', 'editor');
  const reviewer = await addMember(request, world, 'Rae Reviewer', 'reviewer');
  const reader = await addMember(request, world, 'Vera Viewer', 'viewer');
  const page = await openAs(browser, world, editor);
  const id = await createPageInSpace(page, world, 'Leave policy');
  await expect(badgeOf(page)).toHaveText('Saved');
  await typeAtEnd(page, 'Twenty days of leave.');
  await expect(badgeOf(page)).toHaveText('Draft');
  await page.getByRole('button', { name: 'Send for review' }).click();
  await expect(badgeOf(page)).toHaveText('Waiting for review');
  await expect(page.getByRole('button', { name: 'Send for review' })).toHaveCount(0);

  const reads = await openAs(browser, world, reader);
  await reads.goto(`/w/${world.slug}/p/${id}`);
  await expectConnected(reads);
  await expect(editorOf(reads)).toContainText('Twenty days');
  await expect(badgeOf(reads)).toHaveCount(0);
  await expect(reads.getByRole('main')).not.toContainText(/review|draft/i);

  const reviews = await openAs(browser, world, reviewer);
  await reviews.goto(`/w/${world.slug}/p/${id}`);
  await reviews.getByRole('main').getByRole('link', { name: 'Review', exact: true }).click();
  await expect(reviews).toHaveURL(/\/reviews/);
  const { latestVersion } = await call<{ latestVersion: { id: string } }>(request, `/pages/${id}`, { account: reviewer, tenantId: world.tenantId });
  await call(request, `/versions/${latestVersion.id}/reject`, { account: reviewer, tenantId: world.tenantId, method: 'POST', data: { review_note: 'It is twenty-one.' } });
  await page.reload();
  await expect(badgeOf(page)).toHaveText('Not approved. Rae Reviewer: “It is twenty-one.”');
  await reads.reload();
  await expectConnected(reads);
  await expect(reads.getByRole('main')).not.toContainText(/Rae|approved/i);

  await typeAtEnd(page, ' No: twenty-one.');
  await expect(badgeOf(page)).toHaveText('Draft. Not approved last time. Rae Reviewer: “It is twenty-one.”');
  await runPageAction(page, 'Send for review');
  await expect(badgeOf(page)).toHaveText('Waiting for review');
  await approveAll(request, world, reviewer);
  await page.reload();
  await expect(badgeOf(page)).toHaveText('Approved');

  // "Approved" is not said again of what was typed since.
  await typeAtEnd(page, ' And one more.');
  await expect(badgeOf(page)).not.toHaveText('Approved');
  await expect(badgeOf(page)).toHaveText('Draft');
  await runPageAction(page, 'Send for review');
  await expect(badgeOf(page)).toHaveText('Approved · changes waiting for review');
});

test('without a connection the page keeps the changes and never says Saved until they are sent', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  let down = false;
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/collab/, (ws) => {
    if (down) return void ws.close();
    ws.connectToServer();
    sockets.push(ws);
  });
  const id = await createPageInSpace(page, world, 'On the train');
  await typeAtEnd(page, 'Before the tunnel.');
  await expect(badgeOf(page)).toHaveText('Saved');

  down = true;
  for (const ws of sockets) await ws.close();
  await typeAtEnd(page, ' In the tunnel.');
  await expect(badgeOf(page)).toHaveText('Offline: your changes are kept here', { timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeVisible();
  const said: string[] = [];
  const listening = setInterval(() => void badgeOf(page).textContent().then((t) => said.push(t ?? ''), () => {}), 100);
  await page.waitForTimeout(2000);
  clearInterval(listening);
  expect(said.filter((t) => t === 'Saved')).toEqual([]);

  down = false;
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await expect(badgeOf(page)).toHaveText('Saved', { timeout: 30_000 });
  await expect
    .poll(async () => (await call<{ liveMarkdown: string }>(request, `/pages/${id}`, { account: world.owner, tenantId: world.tenantId })).liveMarkdown)
    .toContain('In the tunnel.');
});

test('far down a long page the bar says how it stands', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const { id } = await call<{ id: string }>(request, '/pages', {
    account: world.owner,
    tenantId: world.tenantId,
    method: 'POST',
    data: { space_id: world.spaceId, title: 'Long', slug: `long-${world.suffix}`, parent_id: null, markdown: Array.from({ length: 80 }, (_, i) => `Line ${i}.`).join('\n\n') },
  });
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/p/${id}`);
  await expect(badgeOf(page)).toHaveText('Saved');
  const bar = page.getByRole('banner');
  await expect(bar.getByText('Saved')).toHaveCount(0);
  await typeAtEnd(page, ' The end.');
  await expect(bar.getByText('Saved')).toBeVisible();
});

test('a file that cannot be read says so with a way to try again, and Home lists it; a page that search has not read yet is not there', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const broken = await uploadViaApi(request, world, world.owner, { ...fakePdf('Scan.pdf', world.suffix, 'x'), buffer: Buffer.from('%PDF-1.4 nothing readable') });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Just written');
  await typeAtEnd(page, 'Some words.');
  await expect.poll(async () => (await call<{ badge: string }>(request, `/files/${broken}`, { account: world.owner, tenantId: world.tenantId })).badge, { timeout: 60_000 }).toBe('Extraction failed');

  await page.goto(`/w/${world.slug}`);
  const attention = page.getByRole('region', { name: 'Needs attention' });
  await expect(attention.getByRole('link')).toHaveCount(1);
  await expect(attention).toContainText('Not in search');
  await attention.getByRole('link', { name: /Scan\.pdf/ }).click();
  const status = page.getByRole('status', { name: /^File status:/ });
  await expect(status).toContainText('Saved. Its text can’t be searched');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});
