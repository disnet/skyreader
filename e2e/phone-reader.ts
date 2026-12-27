import type { Page } from '@playwright/test';
import { expect } from './fixtures';

/** The phone reader opens on the plain page: tap beside the text for its controls. */
export async function liftPage(page: Page) {
  if (await page.locator('.strip.shown').count()) return;
  await expect(page.locator('.reader-body p').first()).toBeAttached({ timeout: 15_000 });
  await page.mouse.click(4, 400);
  await expect(page.locator('.strip')).toHaveClass(/shown/);
}
