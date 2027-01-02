import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';

/** The sign-in page's ways on. The provider's own page is stood in for. */
const PROVIDER = 'https://provider.example/authorize';

async function watchLogin(page: Page) {
  const asked: Record<string, string>[] = [];
  await page.route('**/api/auth/login?*', async (route) => {
    asked.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    await route.fulfill({ json: { authUrl: PROVIDER } });
  });
  await page.route(`${PROVIDER}*`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Provider</h1>' })
  );
  return asked;
}

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

test('a newcomer goes straight to sign-up, and keeps where they were headed', async ({ page }) => {
  const asked = await watchLogin(page);
  await page.goto('/auth/login?returnUrl=%2Fshelf');
  await button(page, 'Create an account').click();
  await page.waitForURL(PROVIDER);
  expect(asked).toEqual([{ pds: 'https://bsky.social', mode: 'signup', returnUrl: '/shelf' }]);
});

test('someone with Bluesky signs in there without typing a handle', async ({ page }) => {
  const asked = await watchLogin(page);
  await page.goto('/auth/login');
  await button(page, 'I have a Bluesky account').click();
  await page.waitForURL(PROVIDER);
  expect(asked).toEqual([{ pds: 'https://bsky.social', mode: 'signin' }]);

  // Back works, whether or not the browser kept the page as it was.
  await page.goBack();
  await expect(button(page, 'I have a Bluesky account')).toBeEnabled();
});

test('a handle, or another provider, is one step further', async ({ page }) => {
  const asked = await watchLogin(page);
  await page.goto('/auth/login');
  await button(page, 'Choose a different provider').click();
  await button(page, 'Back').click();
  await button(page, 'Use another Atmosphere account').click();
  const handle = page.getByLabel('Your handle');
  await expect(handle).toBeFocused();
  await handle.fill('me.example.com');
  await handle.press('Enter');
  await page.waitForURL(PROVIDER);

  await page.goto('/auth/login');
  await button(page, 'Choose a different provider').click();
  await button(page, /Eurosky/).click();
  await page.waitForURL(PROVIDER);
  expect(asked).toEqual([
    { handle: 'me.example.com' },
    { pds: 'https://eurosky.social', mode: 'signup' },
  ]);
});

test('accounts used here before come first', async ({ page }) => {
  const asked = await watchLogin(page);
  await page.goto('/auth/login');
  await page.evaluate(() =>
    localStorage.setItem(
      'skyreader-recent-users',
      JSON.stringify([{ handle: 'reader.example.com', displayName: 'A Reader' }])
    )
  );
  await page.reload();
  await button(page, 'Use a different account').click();
  await expect(button(page, 'Create an account')).toBeVisible();
  await button(page, 'Back to saved accounts').click();
  await button(page, /^A Reader/).click();
  await page.waitForURL(PROVIDER);
  expect(asked).toEqual([{ handle: 'reader.example.com' }]);
});

test('a sign-in that can’t start says so, and can be tried again', async ({ page }) => {
  await page.route('**/api/auth/login?*', (route) =>
    route.fulfill({ status: 403, json: { error: 'Not today.' } })
  );
  await page.goto('/auth/login');
  await button(page, 'Create an account').click();
  await expect(page.getByRole('alert')).toHaveText('Not today.');
  await expect(button(page, 'Create an account')).toBeEnabled();
});
