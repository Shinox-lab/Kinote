import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import type { PartnerAccount } from '@kinote/contracts';
import { uniqueSuffix } from './support.js';

// Someone a partner let in sets up a login of their own, by email, and signs in without the partner's dashboard.
// It needs email on, which the other specs need off:
//   E2E_MAIL_FILE=$(mktemp) pnpm e2e:local e2e/partner-own-login.spec

const MAIL = process.env.E2E_MAIL_FILE;
test.skip(process.env.E2E_MODE !== 'local' || !MAIL, 'needs the local stack with E2E_MAIL_FILE');

const API = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 18787}`;
const TOKEN = process.env.CONTROL_PLANE_TOKENS?.split(',')[0]?.trim() ?? 'e2e-control-plane-token-0123456789abcdef';
const PASSWORD = 'a-long-quiet-password';

test('an owner sets up a login, confirms it from their email, and signs in directly until it is taken away', async ({ request, page, browser }) => {
  const call = async <T,>(token: string, method: string, path: string, data?: object): Promise<T> => {
    const res = await request.fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(data ? { data } : {}) });
    expect(res.ok(), `${method} ${path} ${res.status()} ${await res.text()}`).toBe(true);
    return (await res.json()) as T;
  };
  const { token } = await call<{ token: string }>(TOKEN, 'POST', `/internal/v1/partners/p-${uniqueSuffix()}/credentials`, { name: 'Acme Booking' });
  const account = await call<PartnerAccount>(token, 'POST', '/api/v1/partner/accounts', { external_id: randomUUID(), name: 'Rose Spa', template: 'salon', timezone: 'Asia/Kuala_Lumpur' });
  const at = `/api/v1/partner/accounts/${account.external_id}`;
  const link = async (person_ref: string, own_login?: boolean) =>
    (await call<{ url: string }>(token, 'POST', `${at}/sign-in-links`, { person_ref, name: 'Rosa Tan', ...(own_login === undefined ? {} : { own_login }) })).url;
  const email = `rosa-${uniqueSuffix()}@example.test`;
  const welcome = (p = page) => expect(p.getByRole('heading', { name: 'Welcome back, Rosa' })).toBeVisible();

  // Staff are not offered one, and typing the address does not help.
  await page.goto(await link('staff'));
  await welcome();
  await page.getByRole('button', { name: 'Account' }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Sign out']);
  await page.goto('/account');
  await welcome();

  // The owner is.
  await page.goto(await link('owner', true));
  await welcome();
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Set up my own login' }).click();
  await expect(page.getByRole('heading', { name: 'Set up your own login' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.screenshot({ path: 'test-results/own-login-set-up.png' });
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  // Opened on another device: the link alone does nothing, with the password it signs them in.
  const mails = fs.readFileSync(MAIL!, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { to: string; text: string });
  const confirm = mails.filter((m) => m.to === email).at(-1)!.text.match(/https?:\/\/\S+#lwpl_[\w-]+/)![0];
  const phone = await browser.newContext();
  const other = await phone.newPage();
  await other.goto(confirm);
  await expect(other.getByRole('heading', { name: 'Confirm your login' })).toBeVisible();
  expect(other.url()).not.toContain('lwpl_');
  await other.getByLabel('Password').fill('not-what-they-chose');
  await other.getByRole('button', { name: 'Confirm and sign in' }).click();
  await expect(other.getByRole('alert')).toContainText('incorrect');
  await other.getByLabel('Password').fill(PASSWORD);
  await other.screenshot({ path: 'test-results/own-login-confirm.png' });
  await other.getByRole('button', { name: 'Confirm and sign in' }).click();
  await welcome(other);
  await expect(other.getByRole('note')).toContainText('Keep customer records out of here');
  await other.goto(confirm);
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Confirm and sign in' }).click();
  await expect(other.getByRole('alert')).toContainText('expired or was already used');

  // Signed out, they sign in with it; the menu now has their account, and still no other workspace.
  await other.goto('/');
  await welcome(other);
  await other.getByRole('button', { name: 'Account' }).click();
  await other.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Sign in' }).click();
  await welcome(other);
  await other.getByRole('button', { name: 'Account' }).click();
  await other.getByRole('menuitem', { name: 'Account and security' }).click();
  await expect(other.getByText(email)).toBeVisible();
  await other.goto('/new-workspace');
  await welcome(other);
  // The dashboard's link opens the same person without asking.
  await other.goto(await link('owner'));
  await welcome(other);

  // Taken away: neither the open session nor the password lets them in.
  await call(token, 'DELETE', `${at}/people/owner`);
  await other.reload();
  await expect(other.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await other.goto('/sign-in');
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByRole('alert')).toContainText('incorrect');
  await phone.close();
});
