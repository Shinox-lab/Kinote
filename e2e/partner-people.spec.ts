import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import type { PartnerAccount } from '@kinote/contracts';
import { docx } from './fixtures.js';
import { editorOf, expectConnected, newPageHere, signUpAccount, uniqueSuffix } from './support.js';

// Someone a partner lets into its client's workspace by a one-time link: what they see, what they don't, and how it ends.
// The control-plane API makes the partner's credential, as the console does.

test.skip(process.env.E2E_MODE !== 'local', 'the local stack turns the control-plane API on');

const API = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 18787}`;
const TOKEN = process.env.CONTROL_PLANE_TOKENS?.split(',')[0]?.trim() ?? 'e2e-control-plane-token-0123456789abcdef';

async function send<T>(request: APIRequestContext, token: string, method: string, path: string, data?: object): Promise<T> {
  const res = await request.fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(data ? { 'content-type': 'application/json' } : {}) },
    ...(data ? { data: JSON.stringify(data) } : {}),
  });
  expect(res.ok(), `${method} ${path} ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** A partner with one client account, and its calls about that client. */
async function client(request: APIRequestContext) {
  const { token } = await send<{ token: string }>(request, TOKEN, 'POST', `/internal/v1/partners/p-${uniqueSuffix()}/credentials`, { name: 'Acme Booking' });
  const id = randomUUID();
  const account = await send<PartnerAccount>(request, token, 'POST', '/api/v1/partner/accounts', { external_id: id, name: 'Rose Spa', template: 'salon', timezone: 'Asia/Kuala_Lumpur' });
  const at = `/api/v1/partner/accounts/${id}`;
  return {
    account,
    link: async () => (await send<{ url: string }>(request, token, 'POST', `${at}/sign-in-links`, { person_ref: 'owner-1', name: 'Rosa Tan' })).url,
    remove: () => send(request, token, 'DELETE', `${at}/people/owner-1`),
  };
}

test('an owner opens the link, writes and uploads, and sees no plan, members or other workspace', async ({ request, page }) => {
  const spa = await client(request);
  const refused: string[] = [];
  page.on('response', (r) => void (r.url().includes('/api/v1/') && r.status() >= 400 && refused.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`)));

  const url = await spa.link();
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'Welcome back, Rosa' })).toBeVisible();
  // The secret is gone from the address bar.
  expect(page.url()).not.toContain('lwsil_');
  await expect(page.getByRole('note')).toContainText('Keep customer records out of here');

  const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
  await expect(sidebar.getByText('Rose Spa').first()).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Expand Website' })).toBeVisible();
  await expect(sidebar.getByText('Internal', { exact: true })).toBeVisible();
  await sidebar.getByRole('button', { name: 'Expand Rose Spa' }).click();
  await expect(sidebar.getByText('Typed topics')).toBeVisible();
  for (const hidden of ['Capture', 'Reviews', 'Inbox', 'New workspace']) await expect(sidebar.getByText(hidden, { exact: true })).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Account' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Sign out']);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: 'test-results/partner-home.png' });

  // A folder: its name is not a button, and its menu does not rename, move or delete it.
  await sidebar.getByText('Typed topics').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Typed topics' })).toBeVisible();
  await expectConnected(page);
  await page.getByRole('button', { name: 'Page actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Search this space' })).toBeVisible();
  for (const no of ['Rename', 'Move to…', 'Delete', 'Capture here']) await expect(page.getByRole('menuitem', { name: no })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // A page of their own, written live.
  const home = new URL(page.url()).pathname.split('/').slice(0, 3).join('/');
  const slug = await page.evaluate(async (tenantId) => {
    const { token } = JSON.parse(localStorage.getItem('kinote.session')!) as { token: string };
    const spaces = (await (await fetch('/api/v1/spaces', { headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId } })).json()) as Array<{ slug: string; name: string }>;
    return spaces.find((s) => s.name === 'Rose Spa')!.slug;
  }, spa.account.account_id);
  await page.goto(`${home}/s/${slug}`);
  await page.getByRole('button', { name: 'Space actions' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Search this space']);
  await page.keyboard.press('Escape');
  await newPageHere(page, 'Parking');
  await expectConnected(page);
  await editorOf(page).click();
  await page.keyboard.type('Free parking behind the shop.');
  await expect(editorOf(page)).toContainText('Free parking behind the shop.');
  await page.screenshot({ path: 'test-results/partner-page.png' });

  // Internal: theirs to write in, and it says who reads it. The key finds none of it.
  await page.goto(`${home}/s/internal`);
  await expect(page.getByText('Only your team can read this space. The booking bot cannot.')).toBeVisible();
  await page.screenshot({ path: 'test-results/partner-internal.png' });
  await newPageHere(page, 'Supplier prices');
  await expect(page.getByRole('heading', { level: 1, name: 'Supplier prices' })).toBeVisible();
  const seen = await request.post(`${API}/mcp`, {
    headers: { authorization: `Bearer ${spa.account.key!.secret}`, accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'kinote_browse', arguments: { depth: 4 } } },
  });
  expect(await seen.text()).toContain('Parking');
  expect(await seen.text()).not.toMatch(/Supplier prices|Internal/);

  // The website's pages open, and only to read.
  await page.goto(`${home}/p/${spa.account.folders.website}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Website' })).toBeVisible();
  await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);

  // A file added on Home asks where it goes, and offers only the space they may write in.
  await page.goto(home);
  await page.getByLabel('Choose files to upload to a place you choose').setInputFiles(docx('price-list.docx', uniqueSuffix(), 'Price list', 'A facial is 120.'));
  const where = page.getByRole('dialog', { name: 'Where should this file go?' });
  await expect(where.getByRole('list', { name: 'Spaces' }).getByRole('listitem')).toHaveText([/Rose Spa/, /Internal/]);
  await where.getByRole('button', { name: /Rose Spa/ }).click();
  await where.getByRole('button', { name: 'Upload here' }).click();
  await expect(page.getByRole('region', { name: 'Uploads' })).toContainText('price-list.docx');
  await sidebar.getByRole('link', { name: 'Rose Spa', exact: true }).click();
  await expect(page.getByRole('grid').getByRole('row', { name: /^price-list/i })).toBeVisible();

  // Addresses they could type.
  for (const path of ['/account', '/new-workspace']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Welcome back, Rosa' })).toBeVisible();
  }
  // Nothing on these screens asked for something they may not have.
  expect(refused).toEqual([]);

  // Taken away: the next thing they do ends at the way back to their dashboard, not at a password.
  await spa.remove();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await page.goto(url);
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
});

test('a link opened over a Kinote session asks first', async ({ request, browser }) => {
  const spa = await client(request);
  const mia = await signUpAccount(request, 'Mia', uniqueSuffix());
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/sign-in');
  await page.evaluate((s) => localStorage.setItem('kinote.session', JSON.stringify(s)), { ...mia, tenantId: null, tenantSlug: null });
  await page.goto(await spa.link());
  await expect(page.getByRole('heading', { name: 'Open this workspace?' })).toBeVisible();
  await expect(page.getByText('Mia', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open it' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome back, Rosa' })).toBeVisible();
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await context.close();
});
