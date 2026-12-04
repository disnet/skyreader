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

test('shows the public choices with the private backup recommended, and switches them', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  // A reader whose feed list syncs publicly and whose saves are a Semble
  // collection, with every space already granted (so Save, not Allow).
  await authedPage.route('**/api/spaces/intro', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            missing: [],
            lacking: [],
            dismissed: false,
            atmosphericSync: true,
            backingProvider: 'semble',
          },
        })
      : route.fulfill({ json: {} })
  );
  const settingsWrites: unknown[] = [];
  await authedPage.route('**/api/settings', (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    settingsWrites.push(route.request().postDataJSON());
    return route.fulfill({ json: { pdsSyncEnabled: false } });
  });
  const backingWrites: unknown[] = [];
  await authedPage.route('**/api/saved/backing', (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    backingWrites.push(route.request().postDataJSON());
    return route.fulfill({ json: { backing: { provider: 'skyreader' } } });
  });
  await authedPage.route('**/api/spaces/start', (route) =>
    route.fulfill({
      json: { started: { saves: true, subscriptions: true, highlights: false }, missing: [] },
    })
  );

  await authedPage.goto('/home');
  const d = dialog(authedPage);
  await expect(d).toBeVisible({ timeout: 15_000 });
  const feedList = d.getByRole('group', { name: 'Your feed list' });
  const saves = d.getByRole('group', { name: 'Your saves' });
  await expect(feedList).toContainText('Now: public, through Atmospheric sync');
  await expect(saves).toContainText('Now: public, as a collection in Semble');
  // It opens on what the reader has now, with the private backup recommended.
  await expect(feedList.getByRole('radio', { name: /Keep it public/ })).toBeChecked();
  await expect(saves.getByRole('radio', { name: /Keep them in Semble/ })).toBeChecked();
  await expect(feedList).toContainText('Recommended');
  await expect(feedList).toContainText('Current');
  await expect(d.getByRole('button', { name: 'Done' })).toBeVisible();

  // Keep the saves where they are; move the feed list.
  await feedList.getByText('Private backup').click();
  await d.getByRole('button', { name: 'Save' }).click();

  await expect(
    authedPage.getByText(
      /Your feed list no longer syncs publicly; what’s already on your account stays\./
    )
  ).toBeVisible({ timeout: 15_000 });
  expect(settingsWrites).toEqual([{ pdsSyncEnabled: false }]);
  expect(backingWrites).toEqual([]);
  await expect(d).toBeHidden();
});

for (const granted of [true, false]) {
  test(`Allow makes the feed-list switch only once the grant is back (${granted ? 'granted' : 'refused'})`, async ({
    authedPage,
    testUser,
  }) => {
    await seedSpacesIntroUnanswered(testUser);
    // Sync on, the subscriptions space not granted yet: the switch waits for it.
    let reads = 0;
    await authedPage.route('**/api/spaces/intro', (route) => {
      if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
      reads++;
      const lacking = reads === 1 || !granted ? ['subscriptions'] : [];
      return route.fulfill({
        json: {
          missing: [],
          lacking,
          dismissed: false,
          atmosphericSync: true,
          backingProvider: 'skyreader',
        },
      });
    });
    await authedPage.route('**/api/auth/upgrade', (route) =>
      route.fulfill({ json: { authUrl: granted ? '/home' : '/home?spaces=unavailable' } })
    );
    const settingsWrites: unknown[] = [];
    await authedPage.route('**/api/settings', (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      settingsWrites.push(route.request().postDataJSON());
      return route.fulfill({ json: { pdsSyncEnabled: false } });
    });
    await authedPage.route('**/api/spaces/start', (route) =>
      route.fulfill({
        json: {
          started: { saves: false, subscriptions: granted, highlights: false },
          missing: [],
        },
      })
    );

    await authedPage.goto('/home');
    await expect(dialog(authedPage)).toBeVisible({ timeout: 15_000 });
    await dialog(authedPage)
      .getByRole('group', { name: 'Your feed list' })
      .getByText('Private backup')
      .click();
    // Nothing changes before the grant.
    await dialog(authedPage).getByRole('button', { name: 'Allow' }).click();
    expect(settingsWrites).toEqual([]);

    if (granted) {
      await expect(authedPage.getByText(/Your feed list no longer syncs publicly/)).toBeVisible({
        timeout: 15_000,
      });
      expect(settingsWrites).toEqual([{ pdsSyncEnabled: false }]);
    } else {
      await expect(authedPage.getByText(/can’t keep private backups yet/)).toBeVisible({
        timeout: 15_000,
      });
      expect(settingsWrites).toEqual([]);
    }
  });
}
