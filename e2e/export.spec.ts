// Settings -> Workspace -> Export workspace: an admin starts an export, watches it finish (the worker builds it),
// and downloads the zip.
import { readFile } from 'node:fs/promises';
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

  // The console navigates to a signed link, so the browser streams the zip to disk (nothing held in the tab).
  const downloadPromise = page.waitForEvent('download');
  await exports.getByRole('button', { name: 'Download' }).click();
  const download = await downloadPromise;
  expect(download.url()).toContain('/api/v1/export-files/');
  expect(download.suggestedFilename()).toMatch(new RegExp(`^${world.slug}-export-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
});
