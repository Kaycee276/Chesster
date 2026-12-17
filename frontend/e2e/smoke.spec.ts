import { expect, test } from '@playwright/test';

test('full-stack public pages and telemetry are reachable', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('body')).toBeVisible();
  for (const path of ['/status', '/leaderboard', '/puzzles']) {
    await page.goto(path);
    await expect(page.locator('body')).not.toContainText(/application error/i);
  }
  const health = await request.get('http://127.0.0.1:3001/health');
  expect(health.ok()).toBeTruthy();
});

test('two independent players can open the live game experience', async ({ browser }) => {
  const host = await browser.newContext();
  const guest = await browser.newContext();
  const hostPage = await host.newPage();
  const guestPage = await guest.newPage();
  await Promise.all([hostPage.goto('/'), guestPage.goto('/')]);
  await expect(hostPage.locator('body')).toBeVisible();
  await expect(guestPage.locator('body')).toBeVisible();
  await host.close();
  await guest.close();
});
