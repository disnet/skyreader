import { test, expect } from './fixtures';

// The logged-out landing (WelcomePage.svelte). There's no reading without an
// account, so both calls to start lead to the sign-in page; everything else on
// the page is copy and links.
test.describe('Landing page', () => {
  test('says what Skyreader is, and Start reading leads to sign-in', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      "Save what's worth reading.",
      { timeout: 15_000 }
    );
    const starts = page.getByRole('link', { name: 'Start reading' });
    await expect(starts).toHaveCount(2);
    for (const start of await starts.all()) {
      await expect(start).toHaveAttribute('href', '/auth/login');
    }

    await page.getByRole('link', { name: 'See how it works' }).click();
    await expect(page.getByRole('heading', { name: /From saved to understood/ })).toBeInViewport();

    await starts.first().click();
    await expect(page).toHaveURL(/\/auth\/login/, { timeout: 15_000 });
  });
});
