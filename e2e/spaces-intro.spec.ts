import { test, expect } from './fixtures';
import { seedSpacesIntroUnanswered } from './seed';

// The private backups' permission ribbon, for a reader whose sign-in predates
// the space permissions (the seeded sessions hold none).

const ribbon = (page: import('@playwright/test').Page) =>
  page
    .locator('.scope-upgrade-banner')
    .filter({ hasText: 'Private backups of your library need one more permission.' });

test('asks in the ribbon; Dismiss keeps it away, after a reload too', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  await authedPage.goto('/home');
  await expect(ribbon(authedPage)).toBeVisible({ timeout: 15_000 });
  await expect(ribbon(authedPage).getByRole('link', { name: 'Learn more' })).toHaveAttribute(
    'href',
    /\/your-data\/#private-backups$/
  );

  const answered = authedPage.waitForResponse(
    (r) => r.url().includes('/api/spaces/intro') && r.request().method() === 'POST'
  );
  await ribbon(authedPage).getByRole('button', { name: 'Dismiss' }).click();
  await answered;
  await expect(ribbon(authedPage)).toBeHidden();

  await authedPage.reload();
  await expect(authedPage.getByRole('heading', { name: 'Welcome to Skyreader' })).toBeVisible({
    timeout: 15_000,
  });
  await expect(ribbon(authedPage)).toBeHidden();
});

for (const granted of [true, false]) {
  test(`Allow access asks for the permission, and the return starts what it can (${granted ? 'granted' : 'refused'})`, async ({
    authedPage,
    testUser,
  }) => {
    await seedSpacesIntroUnanswered(testUser);
    // Stand in for the provider: the upgrade comes straight back to Home.
    await authedPage.route('**/api/auth/upgrade', (route) =>
      route.fulfill({ json: { authUrl: granted ? '/home' : '/home?spaces=unavailable' } })
    );
    let starts = 0;
    await authedPage.route('**/api/spaces/start', (route) => {
      starts++;
      return route.fulfill({
        json: {
          started: { saves: granted, subscriptions: granted, highlights: granted },
          missing: [],
        },
      });
    });

    await authedPage.goto('/home');
    await expect(ribbon(authedPage)).toBeVisible({ timeout: 15_000 });
    await ribbon(authedPage).getByRole('button', { name: 'Allow access' }).click();

    await expect(
      authedPage.getByText(
        granted
          ? 'Private backup on. Your saves, feed list and highlights will copy over in the background.'
          : /can’t keep private backups yet/
      )
    ).toBeVisible({ timeout: 15_000 });
    expect(starts).toBe(1);
  });
}
