import { expect, test, type Page } from '@playwright/test';

/** Everything the page reports as an error, including the shaders that the graphics card refuses. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  return errors;
}

/** Goes through the menus until the choice of the track. */
async function openTrackMenu(page: Page): Promise<void> {
  await page.goto('/');
  const next = page.locator('#menus button.primary').first();
  await expect(next).toBeVisible();
  await expect(async () => {
    if (await page.locator('.track-grid').isVisible()) return;
    await next.click();
    await expect(page.locator('.track-grid')).toBeVisible({ timeout: 500 });
  }).toPass();
}

test('Alpine Wilds is previewed in the menu, loads, and can be driven', async ({ page }, testInfo) => {
  const errors = watchErrors(page);
  await openTrackMenu(page);

  const card = page.locator('.track-card[data-id="track_5"]');
  await card.click();
  await expect(card.locator('[data-track-preview="track_5"]')).toHaveClass(/preview-ready/, { timeout: 60_000 });
  await testInfo.attach('menu', { body: await page.screenshot(), contentType: 'image/png' });

  await page.locator('#t-start').click();
  const speed = page.locator('#hud-speed');
  await expect(speed).toBeVisible({ timeout: 60_000 });
  await expect(speed).toHaveText('0');

  // The throttle has no effect before the end of the countdown.
  await page.keyboard.down('ArrowUp');
  await expect.poll(async () => Number(await speed.textContent()), { timeout: 30_000 }).toBeGreaterThan(100);
  await testInfo.attach('race', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.up('ArrowUp');

  expect(errors).toEqual([]);
});
