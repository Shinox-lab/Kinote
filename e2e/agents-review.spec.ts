import { expect, test } from '@playwright/test';
import { call, openAs, seedWorld } from './support.js';

// The ABC Clinic case: a booking bot with Always review on files three pages; the owner sees how many wait, opens them
// from the agent's row, and sees the summary change when the switch goes off.
test('an always-reviewed agent: its waiting count links to its changes, and the summary follows the switch', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const as = { account: world.owner, tenantId: world.tenantId };
  const agent = await call<{ id: string }>(request, '/agents', { ...as, method: 'POST', data: { name: 'ABC Clinic bot' } });
  await call(request, `/agents/${agent.id}`, { ...as, method: 'PATCH', data: { always_review: true } });
  await call(request, `/spaces/${world.spaceId}/grants`, {
    ...as,
    method: 'POST',
    data: { principal_type: 'agent', principal_id: agent.id, role: 'editor' },
  });
  const { token } = await call<{ token: string }>(request, `/agents/${agent.id}/tokens`, {
    ...as,
    method: 'POST',
    data: { name: 'Booking app', scopes: ['read', 'capture', 'edit'] },
  });

  for (const [i, title] of ['Opening hours', 'Doctors', 'Prices'].entries()) {
    const res = await request.post('/mcp', {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' },
      data: {
        jsonrpc: '2.0',
        id: i + 1,
        method: 'tools/call',
        params: { name: 'kinote_create', arguments: { under: world.spaceId, title, markdown: `${title} for the clinic.` } },
      },
    });
    expect(res.status()).toBe(200);
    expect(JSON.stringify(await res.json())).toContain('waiting_for_review');
  }

  const page = await openAs(browser, world, world.owner);
  await page.goto(`/w/${world.slug}/admin/agents`);
  const view = page.getByRole('link', { name: 'View 3 changes from ABC Clinic bot waiting for review' }).first();
  await expect(page.getByText('3 changes waiting for review').first()).toBeVisible();

  await page.getByRole('button', { name: /^ABC Clinic bot/ }).click();
  const summary = page.getByRole('group', { name: 'Summary of ABC Clinic bot' });
  await expect(summary).toContainText('changes wait for review (set on this agent).');

  await page.getByRole('region', { name: 'Agent ABC Clinic bot' }).getByLabel("Always review this agent's changes").uncheck();
  await expect(summary).toContainText('changes go live without review.');

  await view.click();
  await expect(page).toHaveURL(new RegExp(`/w/${world.slug}/reviews\\?agent=${agent.id}`));
  await expect(page.getByText('Showing changes from ABC Clinic bot')).toBeVisible();
  await expect(page.getByRole('main').getByText('3 waiting', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(page.getByText('Showing changes from ABC Clinic bot')).toHaveCount(0);
});
