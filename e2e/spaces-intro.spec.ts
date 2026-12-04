import { test, expect } from './fixtures';
import { seedSpacesIntroUnanswered } from './seed';

// The one-time private-backups dialog, for a reader whose sign-in predates the
// space permissions (the seeded sessions hold none).

const dialog = (page: import('@playwright/test').Page) =>
  page.getByRole('dialog', { name: 'A private backup of your library' });

test('asks once; Not now keeps it away, after a reload too', async ({ authedPage, testUser }) => {
  await seedSpacesIntroUnanswered(testUser);
  await authedPage.goto('/home');
  await expect(dialog(authedPage)).toBeVisible({ timeout: 15_000 });
  await expect(dialog(authedPage)).toContainText('saves, feed list and highlights');

  const answered = authedPage.waitForResponse(
    (r) => r.url().includes('/api/spaces/intro') && r.request().method() === 'POST'
  );
  await dialog(authedPage).getByRole('button', { name: 'Not now' }).click();
  await answered;
  await expect(dialog(authedPage)).toBeHidden();

  await authedPage.reload();
  await expect(authedPage.getByRole('heading', { name: 'Welcome to Skyreader' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(dialog(authedPage)).toBeHidden();
});

test('Allow asks for the permission, and the return starts every move', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  // Stand in for the provider: the upgrade comes straight back to Home.
  await authedPage.route('**/api/auth/upgrade', (route) =>
    route.fulfill({ json: { authUrl: '/home' } })
  );
  let starts = 0;
  await authedPage.route('**/api/spaces/start', (route) => {
    starts++;
    return route.fulfill({
      json: {
        started: { saves: true, subscriptions: true, highlights: true },
        missing: [],
      },
    });
  });

  await authedPage.goto('/home');
  await expect(dialog(authedPage)).toBeVisible({ timeout: 15_000 });
  await dialog(authedPage).getByRole('button', { name: 'Allow' }).click();

  await expect(
    authedPage.getByText(
      'Private backup on. Your saves, feed list and highlights will copy over in the background.'
    )
  ).toBeVisible({ timeout: 15_000 });
  expect(starts).toBe(1);
  await expect(dialog(authedPage)).toBeHidden();
});
