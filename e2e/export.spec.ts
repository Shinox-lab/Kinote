// Settings -> Workspace -> Export workspace: an admin starts an export, watches it finish (the worker builds it),
// and downloads the zip.
import { expect, test } from '@playwright/test';
import { createPageInSpace, openAs, seedWorld } from './support.js';

test('an admin exports the workspace and downloads the zip', async ({ browser, request }) => {
  const world = await seedWorld(request, { reviewRequired: false });
  const page = await openAs(browser, world, world.owner);
  await createPageInSpace(page, world, 'Onboarding');
  await page.goto(`/w/${world.slug}/admin/workspace`);

  const section = page.getByRole('region', { name: 'Export workspace' });
  await section.getByRole('button', { name: 'Export workspace' }).click();
  const exports = section.getByRole('list', { name: 'Recent exports' });
  await expect(exports.getByText(/^Ready, available until/)).toBeVisible({ timeout: 60_000 });
  await expect(section.getByRole('button', { name: 'Export workspace' })).toBeEnabled();

  const downloadPromise = page.waitForEvent('download');
  const zipReply = page.waitForResponse((r) => r.url().includes('/api/v1/exports/') && r.url().endsWith('/download'));
  await exports.getByRole('button', { name: 'Download' }).click();
  const reply = await zipReply;
  expect(reply.status()).toBe(200);
  expect(reply.headers()['content-type']).toBe('application/zip');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(new RegExp(`^${world.slug}-export-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
});
