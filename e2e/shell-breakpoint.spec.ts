import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

/**
 * Which layout a window gets depends on the pointer as well as the width (see
 * frontend/src/lib/utils/shellMedia.js). A mouse-driven window between 851px and
 * 1000px — a desktop PWA, a half-screen window, a laptop at 150% scaling — gets
 * the places across the top, not the phone layout whose bottom bar slides away on
 * scroll. Touch screens keep the phone layout up to 1000px.
 */
const topBar = (page: Page) => page.locator('header').getByRole('navigation', { name: 'Places' });
const bottomBar = (page: Page) => page.locator('.mobile-bottom-bar');

test.describe('narrow desktop window', () => {
  test.use({ viewport: { width: 900, height: 800 } });

  test('has the places across the top', async ({ authedPage: page }) => {
    await page.goto('/feeds');
    await expect(topBar(page)).toBeVisible();
    await expect(bottomBar(page)).toHaveCount(0);
  });
});

for (const { name, use } of [
  { name: 'touch screen at the same width', use: { width: 900, hasTouch: true } },
  { name: 'phone-width window with a mouse', use: { width: 700, hasTouch: false } },
]) {
  test.describe(name, () => {
    test.use({ viewport: { width: use.width, height: 800 }, hasTouch: use.hasTouch });

    test('keeps the phone layout', async ({ authedPage: page }) => {
      await page.goto('/feeds');
      await expect(bottomBar(page)).toBeVisible();
      await expect(topBar(page)).toHaveCount(0);
    });
  });
}
