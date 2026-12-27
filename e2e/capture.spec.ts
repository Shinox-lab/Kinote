import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { addMember, approveAll, call, openAs, seedWorld, type Account, type World } from './support.js';

// The Capture page: send anything, follow what the routing engine did with it,
// and take it back. The local stack routes captures with the deterministic model.

interface CaptureRow {
  id: string;
  status: string;
}
interface CaptureDetailRow {
  capture: CaptureRow;
  thread: Array<{ author: string; body: string; options: Array<{ label: string }> | null }>;
}

let world: World;

/** A page made through the API, snapshotted and left until the worker has indexed it. */
async function indexedPage(
  request: APIRequestContext,
  title: string,
  markdown: string,
  spaceId = world.spaceId,
  parentId: string | null = null
): Promise<string> {
  const as = { account: world.owner, tenantId: world.tenantId };
  const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Math.random().toString(36).slice(2, 7)}`;
  const page = await call<{ id: string }>(request, '/pages', {
    ...as,
    method: 'POST',
    data: { space_id: spaceId, parent_id: parentId, title, slug, markdown },
  });
  await call(request, `/pages/${page.id}/snapshot`, { ...as, method: 'POST' });
  await expect
    .poll(async () => (await call<{ badge: string }>(request, `/pages/${page.id}`, as)).badge, { timeout: 30_000 })
    .toMatch(/^Indexed/);
  return page.id;
}

async function captures(request: APIRequestContext, account: Account = world.owner): Promise<CaptureRow[]> {
  return call<CaptureRow[]>(request, '/captures', { account, tenantId: world.tenantId });
}

/** Sends a capture through the API and waits until the engine has finished with it. */
async function captureVia(request: APIRequestContext, text: string, pageId?: string): Promise<string> {
  const as = { account: world.owner, tenantId: world.tenantId };
  const created = await call<CaptureRow>(request, '/captures', {
    ...as,
    method: 'POST',
    data: { text, ...(pageId ? { scope_page_id: pageId } : {}) },
  });
  await expect
    .poll(async () => (await call<CaptureDetailRow>(request, `/captures/${created.id}`, as)).capture.status, { timeout: 15_000 })
    .not.toMatch(/^(queued|routing)$/);
  return created.id;
}

/** The live page's editor text. */
async function pageText(browser: Browser, pageId: string): Promise<string> {
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/p/${pageId}`);
  await expect(page.getByRole('status', { name: 'Presence: connected' })).toBeVisible();
  const text = (await page.getByRole('textbox').first().innerText()).replace(/\s+/g, ' ');
  await page.context().close();
  return text;
}

async function openCapture(browser: Browser, query = ''): Promise<Page> {
  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/capture${query}`);
  await expect(page.getByRole('heading', { name: 'Capture', level: 1 })).toBeVisible();
  return page;
}

test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext();
  world = await seedWorld(request, { reviewRequired: false });
});

test.describe('Capture page', () => {
  let billing: string;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    billing = await indexedPage(request, 'Billing service', 'Billing uses Stripe.\n\nInvoices go out monthly.');
  });

  test('the receipt appears without reloading', async ({ browser }) => {
    const page = await openAs(browser, world, world.owner);
    await page.goto(`/w/${world.slug}`);
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Capture' }).click();
    await expect(page.getByRole('heading', { name: 'Capture', level: 1 })).toBeVisible();

    await page.goto(`/w/${world.slug}/capture?page=${billing}`);
    await expect(page.getByLabel('Limit to')).toHaveValue(`page:${billing}`);
    await expect(page.getByLabel('Limit to').locator('option:checked')).toHaveText('This page: Billing service');
    await page.getByLabel('What do you want to file?').fill('Billing moved to Adyen.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();

    const card = page.getByRole('article').filter({ hasText: 'Billing moved to Adyen.' }).first();
    await expect(card.getByText('Applied', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  test('sending twice quickly makes one capture', async ({ browser, request }) => {
    const before = (await captures(request)).length;
    const page = await openCapture(browser, `?page=${billing}`);
    await page.getByLabel('What do you want to file?').fill('Invoices are emailed.');
    await page.getByRole('button', { name: 'Send', exact: true }).dblclick();
    await page.waitForTimeout(2_000);
    expect((await captures(request)).length).toBe(before + 1);
  });

  test('the count turns red past 20,000 characters and Send is off', async ({ browser }) => {
    const page = await openCapture(browser);
    await page.getByLabel('What do you want to file?').fill('a'.repeat(20_001));
    await expect(page.getByText('20,001 / 20,000')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  });

  test('the Capture page fits a phone', async ({ browser }) => {
    const page = await openCapture(browser);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Capture', level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('a question is answered inline', async ({ browser, request }) => {
    await indexedPage(request, 'Team', 'Aisha Rahman leads Payments.');
    await indexedPage(request, 'People', 'Aisha Tan leads Search.');
    const as = { account: world.owner, tenantId: world.tenantId };
    // The entity graph is built by the worker after indexing: ask until the engine knows both.
    await expect(async () => {
      const created = await call<CaptureRow>(request, '/captures', { ...as, method: 'POST', data: { text: 'Aisha is on leave.' } });
      await expect
        .poll(async () => (await call<CaptureDetailRow>(request, `/captures/${created.id}`, as)).capture.status, { timeout: 10_000 })
        .not.toMatch(/^(queued|routing)$/);
      const detail = await call<CaptureDetailRow>(request, `/captures/${created.id}`, as);
      expect(detail.thread.some((m) => m.body === 'Which Aisha do you mean?')).toBe(true);
    }).toPass({ timeout: 60_000 });

    const page = await openCapture(browser);
    const card = page.getByRole('article').filter({ hasText: 'Which Aisha do you mean?' }).first();
    await card.getByRole('button', { name: 'Aisha Rahman' }).click();
    await expect(card.getByText('You answered: Aisha Rahman')).toBeVisible();
  });

  test('undo shows what was undone', async ({ browser, request }) => {
    const target = await indexedPage(request, 'Undo billing', 'Billing uses Stripe.');
    await captureVia(request, 'Billing moved to Adyen.', target);
    expect(await pageText(browser, target)).toContain('Billing moved to Adyen.');

    const page = await openCapture(browser);
    const card = page.getByRole('article').first();
    await card.getByRole('region', { name: 'Undo billing' }).getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Undid 1 change.' })).toBeVisible();
    expect(await pageText(browser, target)).toContain('Billing uses Stripe.');
  });

  test('wrong page moves the fact', async ({ browser, request }) => {
    const from = await indexedPage(request, 'Move billing', 'Billing uses Stripe.');
    const to = await indexedPage(request, 'Runbook Moves', 'Page the on-call.');
    await captureVia(request, 'Billing has a new dashboard.', from);

    const page = await openCapture(browser);
    const card = page.getByRole('article').first();
    await card.getByRole('button', { name: 'Wrong page → move to…' }).click();
    await card.getByLabel('Find a page').fill('Runbook Moves');
    await card.getByRole('button', { name: 'Runbook Moves' }).click();
    await expect.poll(() => pageText(browser, to), { timeout: 20_000 }).toContain('Billing has a new dashboard.');
    expect(await pageText(browser, from)).not.toContain('Billing has a new dashboard.');
  });

  test('a fact nobody can place waits in Needs a home and can be placed', async ({ browser, request }) => {
    const scope = await indexedPage(request, 'Lunch scope', 'Billing uses Stripe.');
    const to = await indexedPage(request, 'Runbook Places', 'Page the on-call.');
    await captureVia(request, 'Lunch is at noon.', scope);

    const page = await openCapture(browser);
    const home = page.getByRole('region', { name: 'Needs a home' });
    const item = home.getByRole('listitem').filter({ hasText: 'Lunch is at noon.' }).first();
    await item.getByRole('button', { name: 'Place…' }).click();
    await item.getByLabel('Find a page').fill('Runbook Places');
    await item.getByRole('button', { name: 'Runbook Places' }).click();
    await expect(home.getByText('Lunch is at noon.')).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => pageText(browser, to), { timeout: 20_000 }).toContain('Lunch is at noon.');
  });

  test('dismiss removes it from Needs a home', async ({ browser, request }) => {
    const scope = await indexedPage(request, 'Dismiss scope', 'Billing uses Stripe.');
    await captureVia(request, 'The coffee machine is broken.', scope);
    const page = await openCapture(browser);
    const home = page.getByRole('region', { name: 'Needs a home' });
    const item = home.getByRole('listitem').filter({ hasText: 'The coffee machine is broken.' });
    await item.getByRole('button', { name: 'Dismiss' }).click();
    await expect(home.getByText('The coffee machine is broken.')).toHaveCount(0);
  });

  test('undo names the block someone changed since', async ({ browser, request }) => {
    const target = await indexedPage(request, 'Kept billing', 'Billing uses Stripe.\n\nInvoices go out monthly.');
    await captureVia(request, 'Billing moved to Adyen. Invoices now go out weekly.', target);
    // A person edits the Adyen block in the editor after the engine did.
    const editorPage = await openAs(browser, world, world.owner);
    await editorPage.goto(`/w/${world.slug}/p/${target}`);
    await expect(editorPage.getByRole('status', { name: 'Presence: connected' })).toBeVisible();
    await editorPage.getByText('Billing moved to Adyen.').click();
    await editorPage.keyboard.press('End');
    await editorPage.keyboard.type(' And PayPal.');
    await expect.poll(() => pageText(browser, target), { timeout: 20_000 }).toContain('And PayPal.');

    const page = await openCapture(browser);
    const card = page.getByRole('article').first().getByRole('region', { name: 'Kept billing' });
    await card.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Undid 1 change. 1 changed since, not undone.' })).toBeVisible();
    await expect(card.getByText('Changed since, not undone')).toHaveCount(1);
  });

  test('page undo carries on past a change undone elsewhere', async ({ browser, request }) => {
    const target = await indexedPage(request, 'Elsewhere billing', 'Billing uses Stripe.\n\nInvoices go out monthly.');
    const captureId = await captureVia(request, 'Billing moved to Adyen. Invoices now go out weekly.', target);
    const page = await openCapture(browser);
    const card = page.getByRole('article').first().getByRole('region', { name: 'Elsewhere billing' });
    await expect(card.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    // Another tab undoes the first change while this receipt still lists it as applied.
    const as = { account: world.owner, tenantId: world.tenantId };
    const detail = await call<{ receipt: { spaces: Array<{ pages: Array<{ changes: Array<{ id: string }> }> }> } }>(
      request, `/captures/${captureId}`, as);
    const first = detail.receipt.spaces[0]!.pages[0]!.changes[0]!.id;
    await call(request, `/capture-changes/${first}/undo`, { ...as, method: 'POST' });

    await card.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Undid 1 change.' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    expect(await pageText(browser, target)).toContain('Invoices go out monthly.');
  });

  test('a fact sent from the box shows up in Needs a home without reloading', async ({ browser, request }) => {
    const scope = await indexedPage(request, 'Live lunch scope', 'Billing uses Stripe.');
    const page = await openCapture(browser, `?page=${scope}`);
    await page.getByLabel('What do you want to file?').fill('The picnic is on Friday.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Needs a home' }).getByText('The picnic is on Friday.')).toBeVisible({
      timeout: 15_000,
    });
  });

  test('a receipt card opens the page with the capture\'s blocks highlighted, and Exit leaves', async ({ browser, request }) => {
    const target = await indexedPage(request, 'Highlight billing', 'Billing uses Stripe.\n\nInvoices go out monthly.');
    await captureVia(request, 'Billing moved to Adyen.', target);
    const page = await openCapture(browser);
    await page.getByRole('article').first().getByRole('link', { name: 'Highlight billing' }).click();
    await expect(page).toHaveURL(/\?capture=[0-9a-f-]{36}/);
    await expect(page.getByText('Changes from this capture · Routing engine on behalf of Olive Owner')).toBeVisible();
    const block = page.locator('.bn-block-content', { hasText: 'Billing moved to Adyen.' });
    await expect.poll(() => block.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('rgb(124, 92, 255)');

    await page.getByRole('link', { name: 'Exit' }).click();
    await expect(page.getByText('Changes from this capture')).toHaveCount(0);
    expect(page.url()).not.toContain('capture=');
  });

  test('a removal becomes a suggestion the editor approves on the page', async ({ browser, request }) => {
    const target = await indexedPage(request, 'Suggest billing', 'Billing uses Stripe.\n\nInvoices go out monthly.');
    await captureVia(request, 'Billing no longer uses Stripe.', target);
    const page = await openAs(browser, world, world.owner);
    await page.goto(`/w/${world.slug}/p/${target}`);
    await page.getByRole('button', { name: '1 suggestion' }).click();
    const panel = page.getByRole('region', { name: 'Suggestions' });
    await expect(panel.getByText('Removals always wait for a person')).toBeVisible();
    await panel.getByRole('button', { name: 'Approve removal' }).click();
    await expect(page.getByRole('textbox').first()).not.toContainText('Billing uses Stripe.');
    await expect(page.getByRole('button', { name: /suggestion/ })).toHaveCount(0);
  });
});

test.describe('review bundles', () => {
  let reviewWorld: World;
  let ed: Account;
  let rae: Account;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    reviewWorld = await seedWorld(request, { reviewRequired: true });
    ed = await addMember(request, reviewWorld, 'Ed Editor', 'editor');
    rae = await addMember(request, reviewWorld, 'Rae Reviewer', 'reviewer');
    const as = { account: reviewWorld.owner, tenantId: reviewWorld.tenantId };
    const ids: string[] = [];
    for (const [title, markdown] of [
      ['Acme', 'Acme pays yearly.'],
      ['Globex', 'Globex pays quarterly.'],
    ] as const) {
      const page = await call<{ id: string }>(request, '/pages', {
        ...as,
        method: 'POST',
        data: { space_id: reviewWorld.spaceId, title, slug: title.toLowerCase(), markdown },
      });
      await call(request, `/pages/${page.id}/snapshot`, { ...as, method: 'POST' });
      ids.push(page.id);
    }
    await approveAll(request, reviewWorld, rae);
    for (const id of ids) {
      await expect
        .poll(async () => (await call<{ badge: string }>(request, `/pages/${id}`, as)).badge, { timeout: 30_000 })
        .toMatch(/^Indexed/);
    }
  });

  test('approve all from this capture', async ({ browser, request }) => {
    const asEd = { account: ed, tenantId: reviewWorld.tenantId };
    // Cards and the entity graph are built after indexing: send until both pages are waiting.
    await expect(async () => {
      await call(request, '/captures', { ...asEd, method: 'POST', data: { text: 'Acme now pays monthly. Globex now pays monthly.' } });
      await expect
        .poll(async () => (await call<unknown[]>(request, '/reviews', { account: rae, tenantId: reviewWorld.tenantId })).length, { timeout: 10_000 })
        .toBe(2);
    }).toPass({ timeout: 60_000 });

    const page = await openAs(browser, reviewWorld, rae);
    await page.goto(`/w/${reviewWorld.slug}/reviews`);
    await expect(page.getByText('Routing engine on behalf of Ed Editor · from Capture').first()).toBeVisible();
    await page.getByRole('button', { name: 'Approve all from this capture' }).first().click();
    await expect(page.getByRole('region', { name: 'Messages' })).toContainText('Approved 2.');
    await expect(page.getByText('Nothing is waiting for your review.')).toBeVisible();
  });
});

test.describe('Documents', () => {
  /** A space of its own, so the routing engine's candidates are only what the test made. */
  async function clientSpace(request: APIRequestContext, client: string) {
    const as = { account: world.owner, tenantId: world.tenantId };
    const slug = `${client.toLowerCase()}-${Math.random().toString(36).slice(2, 7)}`;
    const space = await call<{ id: string }>(request, '/spaces', { ...as, method: 'POST', data: { name: `${client} space`, slug } });
    const parent = await indexedPage(request, `Client - ${client}`, `${client} is a client. Launch is in November.`, space.id);
    await indexedPage(request, `${client} meeting 1`, 'First meeting agenda.', space.id, parent);
    await indexedPage(request, `${client} 29Sep`, 'Hero video notes.', space.id, parent);
    return { spaceId: space.id, parent };
  }
  const note = (client: string) =>
    `Oct 14 meeting with ${client}\n- ${client} hero video swap.\n- Shop the look.\n- ${client} launch moved to December.`;

  async function send(page: Page, client: string, text: string, fileAs?: string) {
    await page.reload();
    await page.getByLabel('Limit to').selectOption({ label: `${client} space` });
    if (fileAs) await page.getByLabel('File as').selectOption({ label: fileAs });
    await page.getByLabel('What do you want to file?').fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  }

  test('a meeting note becomes its own page and the receipt leads with it', async ({ browser, request }) => {
    await clientSpace(request, 'Zorblax');
    const page = await openCapture(browser);
    await send(page, 'Zorblax', note('Zorblax'));
    const lead = page.getByRole('link', { name: 'New page: Oct 14 meeting with Zorblax under Client - Zorblax' });
    await expect(lead).toBeVisible({ timeout: 20_000 });
    const card = page.getByRole('article').filter({ has: lead });
    await expect(card.getByText('Also updated')).toBeVisible();
    await lead.click();
    await expect(page).toHaveURL(/\/p\/[0-9a-f-]+\?capture=/);
  });

  test('the meeting page and the client page link to each other', async ({ browser, request }) => {
    const { parent } = await clientSpace(request, 'Brindle');
    const page = await openCapture(browser);
    await send(page, 'Brindle', note('Brindle'));
    const lead = page.getByRole('link', { name: 'New page: Oct 14 meeting with Brindle under Client - Brindle' });
    await expect(lead).toBeVisible({ timeout: 20_000 });

    // The client page: its changed section says where it came from, and opens the meeting page beside it.
    await page.goto(`/w/${world.slug}/p/${parent}`);
    const chip = page.getByRole('button', { name: 'From: Oct 14 meeting with Brindle' }).first();
    await expect(chip).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('region', { name: 'Connections' }).getByText('Updated by')).toBeVisible();
    await chip.click();
    const peek = page.getByRole('complementary', { name: 'Page preview' });
    await expect(peek.getByRole('heading', { level: 1, name: 'Oct 14 meeting with Brindle' })).toBeVisible();

    // The meeting page lists the client page it updated.
    await expect(peek.getByText('Updated from this page')).toBeVisible();
    await expect(peek.locator('a[href*="capture="]', { hasText: 'Client - Brindle' })).toBeVisible();
  });

  test('a file attached alone becomes its own page, with the file under it', async ({ browser, request }) => {
    await clientSpace(request, 'Tavros');
    const page = await openCapture(browser);
    await page.reload();
    await page.getByLabel('Limit to').selectOption({ label: 'Tavros space' });
    await page.getByLabel('Attach files').setInputFiles({
      name: 'Oct 14 meeting with Tavros.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(note('Tavros')),
    });
    await expect(page.getByText('Oct 14 meeting with Tavros.md')).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const lead = page.getByRole('link', { name: 'New page: Oct 14 meeting with Tavros under Client - Tavros' });
    await expect(lead).toBeVisible({ timeout: 30_000 });
    await lead.click();
    // The file is the new page's child in the tree.
    const tree = page.getByRole('navigation', { name: 'Workspace' });
    await tree.getByRole('button', { name: 'Sidebar options' }).click();
    await page.getByRole('menuitem', { name: 'Show files in the sidebar' }).click();
    await tree.getByRole('button', { name: 'Expand Oct 14 meeting with Tavros' }).click();
    await expect(tree.getByText('Oct 14 meeting with Tavros.md')).toBeVisible();
  });

  test('audio is refused before it is sent', async ({ browser }) => {
    const page = await openCapture(browser);
    await page.getByLabel('Attach files').setInputFiles({ name: 'voice.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3') });
    await expect(page.getByRole('alert').filter({ hasText: "Audio and video can't be read yet." })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  });

  test('Undo on the new page archives it', async ({ browser, request }) => {
    await clientSpace(request, 'Quillon');
    const page = await openCapture(browser);
    await send(page, 'Quillon', note('Quillon'));
    const lead = page.getByRole('region', { name: 'New page' }).filter({ hasText: 'Quillon' });
    await expect(lead).toBeVisible({ timeout: 20_000 });
    const href = await lead.getByRole('link').getAttribute('href');
    const pageId = href!.match(/\/p\/([0-9a-f-]+)/)![1]!;
    await lead.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Undid' })).toBeVisible({ timeout: 15_000 });
    const as = { account: world.owner, tenantId: world.tenantId };
    await expect
      .poll(async () => (await call<{ archivedAt: string | null }>(request, `/pages/${pageId}`, as)).archivedAt, { timeout: 15_000 })
      .not.toBeNull();
  });

  test('File as Updates only makes no page', async ({ browser, request }) => {
    await clientSpace(request, 'Vextra');
    const page = await openCapture(browser);
    await send(page, 'Vextra', note('Vextra'), 'Updates only');
    const card = page.getByRole('article').filter({ hasText: 'Vextra launch moved to December.' }).first();
    await expect(card.getByText('Applied', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText(/New page:/)).toHaveCount(0);
  });

  test('a document with no clear home is placed from Needs a home', async ({ browser, request }) => {
    const as = { account: world.owner, tenantId: world.tenantId };
    const space = await call<{ id: string }>(request, '/spaces', {
      ...as,
      method: 'POST',
      data: { name: 'Plimsoll space', slug: `plimsoll-${Math.random().toString(36).slice(2, 7)}` },
    });
    await indexedPage(request, 'Plimsoll lunch notes', 'Soup on Monday.', space.id);
    const page = await openCapture(browser);
    await send(page, 'Plimsoll', note('Plimsoll'));
    const home = page.getByRole('region', { name: 'Needs a home' });
    const item = home.getByRole('listitem').filter({ hasText: 'Where should “Oct 14 meeting with Plimsoll” go?' });
    await expect(item).toBeVisible({ timeout: 20_000 });
    await item.getByRole('button', { name: 'Another page…' }).click();
    await item.getByLabel('Put it under').fill('Plimsoll lunch notes');
    await item.getByRole('button', { name: 'Plimsoll lunch notes' }).click();
    await item.getByRole('button', { name: 'Create page' }).click();
    await expect(page.getByRole('link', { name: 'New page: Oct 14 meeting with Plimsoll under Plimsoll lunch notes' })).toBeVisible({
      timeout: 20_000,
    });
  });
});

