import { test, expect } from './fixtures';
import { seedSpacesIntroUnanswered } from './seed';

// The private backups' permission ribbon, for a reader whose sign-in predates
// the space permissions (the seeded sessions hold none).

const ribbon = (page: import('@playwright/test').Page) =>
  page.locator('.scope-upgrade-banner').filter({
    hasText: 'Skyreader can now keep your library in a private space in your own account.',
  });

test('asks in the ribbon; Dismiss keeps it away, after a reload too', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  await authedPage.goto('/home');
  await expect(ribbon(authedPage)).toBeVisible({ timeout: 15_000 });
  await expect(ribbon(authedPage).getByRole('link', { name: 'Learn more' })).toHaveAttribute(
    'href',
    /\/your-data\/#your-private-space$/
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
          ? 'Your private space is on. Your saves, feed list and highlights will copy over in the background.'
          : /doesn’t support a private space yet/
      )
    ).toBeVisible({ timeout: 15_000 });
    expect(starts).toBe(1);
  });
}

test('back from allowing, a reader with something public chooses first, then the backup starts', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  // Atmospheric sync on and the saves in Semble; the grant fills every space.
  let reads = 0;
  await authedPage.route('**/api/spaces/intro', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    reads++;
    return route.fulfill({
      json: {
        missing: [],
        lacking: reads === 1 ? ['saves', 'subscriptions', 'highlights'] : [],
        dismissed: false,
        atmosphericSync: true,
        backingProvider: 'semble',
      },
    });
  });
  await authedPage.route('**/api/auth/upgrade', (route) =>
    route.fulfill({ json: { authUrl: '/home' } })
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
  let starts = 0;
  await authedPage.route('**/api/spaces/start', (route) => {
    starts++;
    return route.fulfill({
      json: { started: { saves: false, subscriptions: true, highlights: true }, missing: [] },
    });
  });

  await authedPage.goto('/home');
  await ribbon(authedPage).getByRole('button', { name: 'Allow access' }).click();

  const d = authedPage.getByRole('dialog', { name: 'Your private space' });
  await expect(d).toBeVisible({ timeout: 15_000 });
  const feedList = d.getByRole('group', { name: 'Your feed list' });
  const saves = d.getByRole('group', { name: 'Your saves' });
  // It opens on what the reader has now, with the private space recommended for the feed list.
  await expect(feedList.getByRole('radio', { name: /Keep it public/ })).toBeChecked();
  await expect(saves.getByRole('radio', { name: /Keep them in Semble/ })).toBeChecked();
  await expect(feedList).toContainText('Recommended');
  // Only the feed list carries a recommendation.
  await expect(saves).not.toContainText('Recommended');
  await expect(d.getByRole('button', { name: 'Done' })).toBeVisible();
  // The backup waits for the choice.
  expect(starts).toBe(0);

  await feedList.getByText('Private space').click();
  await d.getByRole('button', { name: 'Save' }).click();

  await expect(authedPage.getByText(/Your feed list no longer syncs publicly/)).toBeVisible({
    timeout: 15_000,
  });
  expect(settingsWrites).toEqual([{ pdsSyncEnabled: false }]);
  expect(backingWrites).toEqual([]);
  expect(starts).toBe(1);
  await expect(d).toBeHidden();
});

test('back from allowing, a reader with nothing public is told what goes in, then the backup starts', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  // Nothing public; the grant fills every space.
  let granted = false;
  await authedPage.route('**/api/spaces/intro', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    return route.fulfill({
      json: {
        missing: [],
        lacking: granted ? [] : ['saves', 'subscriptions', 'highlights'],
        dismissed: false,
        atmosphericSync: false,
        backingProvider: 'skyreader',
      },
    });
  });
  await authedPage.route('**/api/auth/upgrade', (route) => {
    granted = true;
    return route.fulfill({ json: { authUrl: '/home' } });
  });
  let starts = 0;
  await authedPage.route('**/api/spaces/start', (route) => {
    starts++;
    return route.fulfill({
      json: { started: { saves: true, subscriptions: true, highlights: true }, missing: [] },
    });
  });

  await authedPage.goto('/home');
  await ribbon(authedPage).getByRole('button', { name: 'Allow access' }).click();

  const d = authedPage.getByRole('dialog', { name: 'Your private space' });
  await expect(d).toBeVisible({ timeout: 15_000 });
  await expect(d).toContainText('Skyreader copies your saves, feed list and highlights into it');
  // Both offered either way, opening on what the reader has now: private.
  await expect(d.getByRole('group')).toHaveCount(2);
  await expect(
    d.getByRole('group', { name: 'Your feed list' }).getByRole('radio', { name: /Private space/ })
  ).toBeChecked();
  await expect(
    d.getByRole('group', { name: 'Your saves' }).getByRole('radio', { name: /Private space/ })
  ).toBeChecked();
  expect(starts).toBe(0);

  await d.getByRole('button', { name: 'Done' }).click();
  await expect(
    authedPage.getByText(
      'Your private space is on. Your saves, feed list and highlights will copy over in the background.'
    )
  ).toBeVisible({ timeout: 15_000 });
  expect(starts).toBe(1);
  await expect(d).toBeHidden();
});

test('back from allowing, a reader with nothing public can make the feed list public and link the saves', async ({
  authedPage,
  testUser,
}) => {
  await seedSpacesIntroUnanswered(testUser);
  let granted = false;
  await authedPage.route('**/api/spaces/intro', (route) => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    return route.fulfill({
      json: {
        missing: [],
        lacking: granted ? [] : ['saves', 'subscriptions', 'highlights'],
        dismissed: false,
        atmosphericSync: false,
        backingProvider: 'skyreader',
      },
    });
  });
  await authedPage.route('**/api/auth/upgrade', (route) => {
    granted = true;
    return route.fulfill({ json: { authUrl: '/home' } });
  });
  await authedPage.route('**/api/subscriptions/private-candidates', (route) =>
    route.fulfill({ json: { candidates: [] } })
  );
  await authedPage.route('**/api/sync/full', (route) =>
    route.fulfill({ json: { success: true, hasMore: false } })
  );
  const settingsWrites: unknown[] = [];
  await authedPage.route('**/api/settings', (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    settingsWrites.push(route.request().postDataJSON());
    return route.fulfill({ json: { pdsSyncEnabled: true } });
  });
  let starts = 0;
  await authedPage.route('**/api/spaces/start', (route) => {
    starts++;
    return route.fulfill({
      json: { started: { saves: true, subscriptions: false, highlights: true }, missing: [] },
    });
  });

  await authedPage.goto('/home');
  await ribbon(authedPage).getByRole('button', { name: 'Allow access' }).click();

  const d = authedPage.getByRole('dialog', { name: 'Your private space' });
  await expect(d).toBeVisible({ timeout: 15_000 });
  await d.getByRole('group', { name: 'Your feed list' }).getByText('Make it public').click();
  await d.getByRole('group', { name: 'Your saves' }).getByText('Make them public').click();
  await d.getByRole('button', { name: 'Save' }).click();

  await expect(authedPage.getByText(/Your feed list is public now\./)).toBeVisible({
    timeout: 15_000,
  });
  expect(settingsWrites).toEqual([{ pdsSyncEnabled: true }]);
  expect(starts).toBe(1);
  // Making them public is Everything's own question, on the Shelf.
  await expect(authedPage).toHaveURL(/\/shelf\?collection=everything/);
  const everything = authedPage.getByRole('dialog', { name: 'Who can see Everything?' });
  await expect(everything.getByRole('radio', { name: 'Anyone' })).toBeChecked({ timeout: 15_000 });
});
