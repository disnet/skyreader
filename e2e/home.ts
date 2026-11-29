import { expect, type Page } from '@playwright/test';

/**
 * Puts a lane that's off by default (utils/homeLayout.ts's isSectionOnByDefault)
 * on Home, the way a reader does: Show more, then its Add button.
 */
export async function addToHome(page: Page, label: string) {
  const more = page.getByRole('region', { name: 'More for Home' });
  const showMore = more.getByRole('button', { name: /^Show more/ });
  const add = more.getByRole('button', { name: `Add ${label} to Home` });
  await expect(showMore.or(add)).toBeVisible({ timeout: 15_000 });
  if (await showMore.isVisible()) await showMore.click();
  await add.click({ timeout: 15_000 });
}
