import { test, expect } from './fixtures';
import { seedSubscription, seedFeedItems, seedItemLabel, cleanupFeedItems } from './seed';

/**
 * Following without an inbox: Home's "New from what you follow" lane picks one
 * recent post per followed source, and unread counts can be turned off.
 */
test.describe('New from what you follow', () => {
  const FEED_URL = 'https://example.com/new-from-follows.xml';
  const FEED_TITLE = 'Quiet Site';
  const DAY = 24 * 60 * 60 * 1000;

  test.afterEach(async () => {
    await cleanupFeedItems(FEED_URL);
  });

  test("Home shows the source's newest recent post, and opening it keeps the tile", async ({
    authedPage,
    testUser,
  }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [
        { guid: 'nff-newest', title: 'Newest Quiet Post' },
        { guid: 'nff-older', title: 'Older Quiet Post' },
        {
          guid: 'nff-stale',
          title: 'Last Month Quiet Post',
          publishedAt: new Date(Date.now() - 30 * DAY).toISOString(),
        },
      ],
      { title: FEED_TITLE, siteUrl: 'https://example.com' }
    );

    await authedPage.goto('/home');
    const lane = authedPage.getByRole('region', { name: 'New from what you follow' });
    // One tile per source: the newest, not the rest of the site's week.
    await expect(lane.getByText('Newest Quiet Post')).toBeVisible({ timeout: 20_000 });
    await expect(lane.getByText('Older Quiet Post')).toHaveCount(0);
    await expect(lane.getByText('Last Month Quiet Post')).toHaveCount(0);

    await lane.getByText('Newest Quiet Post').click();
    await expect(authedPage).toHaveURL(/read=nff-newest/);
    await authedPage.goBack();
    // Read now, but still where it was rather than swapped out under the reader.
    await expect(lane.getByText('Newest Quiet Post')).toBeVisible();
  });

  test('unread counts turn off in Settings, for the account', async ({ authedPage, testUser }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(FEED_URL, [{ guid: 'nff-count', title: 'Counted Post' }], {
      title: FEED_TITLE,
    });

    await authedPage.goto('/feeds');
    const feedsRow = authedPage.locator('.nav-row', { hasText: 'Feeds' }).first();
    await expect(feedsRow.locator('.nav-count')).toBeVisible({ timeout: 20_000 });
    // A source outside any folder carries its own count too.
    const sourceRow = authedPage.locator('.feed-item-wrapper', { hasText: FEED_TITLE });
    if (!(await sourceRow.isVisible())) {
      await authedPage.locator('.header-btn', { hasText: 'Sources' }).click();
    }
    await expect(sourceRow.locator('.nav-count')).toBeVisible();

    await authedPage.goto('/settings');
    const toggle = authedPage.getByRole('checkbox', { name: 'Show unread counts' });
    await expect(toggle).toBeChecked();
    const saved = authedPage.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT'
    );
    await toggle.uncheck();
    await saved;

    // With this device's copy gone, the account's answer is what turns them off.
    await authedPage.evaluate(() => localStorage.removeItem('skyreader-preferences'));
    await authedPage.goto('/feeds');
    await expect(authedPage.locator('.nav-row', { hasText: 'Feeds' }).first()).toBeVisible();
    await expect.poll(() => feedsRow.locator('.nav-count').count(), { timeout: 15_000 }).toBe(0);
    await expect(sourceRow).toBeVisible();
    await expect(sourceRow.locator('.nav-count')).toHaveCount(0);
  });

  test('Group by site folds a busy source to its newest post', async ({ authedPage, testUser }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [
        { guid: 'nff-fold-1', title: 'Busy Post One' },
        { guid: 'nff-fold-2', title: 'Busy Post Two' },
        { guid: 'nff-fold-3', title: 'Busy Post Three' },
      ],
      { title: FEED_TITLE }
    );

    await authedPage.goto('/feeds');
    await expect(
      authedPage.getByRole('link', { name: 'Busy Post Three', exact: true })
    ).toBeVisible({ timeout: 20_000 });

    await authedPage.getByRole('button', { name: 'Toggle filters' }).click();
    const menu = authedPage.getByRole('dialog', { name: 'Filter' });
    const fold = menu.getByRole('switch', { name: 'Group by site' });
    await fold.click();
    await expect(fold).toHaveAttribute('aria-checked', 'true');
    await authedPage.keyboard.press('Escape');

    await expect(
      authedPage.getByRole('link', { name: 'Busy Post One', exact: true })
    ).toBeVisible();
    await expect(authedPage.getByRole('link', { name: 'Busy Post Two', exact: true })).toHaveCount(
      0
    );
    await expect(
      authedPage.getByRole('link', { name: 'Busy Post Three', exact: true })
    ).toHaveCount(0);
    await authedPage.getByRole('link', { name: `2 more from ${FEED_TITLE}` }).click();
    // The source's own view lists everything it posted.
    await expect(
      authedPage.getByRole('link', { name: 'Busy Post Three', exact: true })
    ).toBeVisible();
  });

  test('without unread counts, Feeds opens on everything', async ({ authedPage, testUser }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(FEED_URL, [{ guid: 'nff-all', title: 'Already Read Post' }], {
      title: FEED_TITLE,
    });
    await seedItemLabel(testUser, { itemKey: 'nff-all', itemType: 'article', label: 'read' });

    await authedPage.goto('/settings');
    const saved = authedPage.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT'
    );
    await authedPage.getByRole('checkbox', { name: 'Show unread counts' }).uncheck();
    await saved;

    await authedPage.goto('/feeds');
    await expect(
      authedPage.getByRole('link', { name: 'Already Read Post', exact: true })
    ).toBeVisible({ timeout: 20_000 });
  });
  test('unread counts turn off from the Filter menu and back on from the Feeds row', async ({
    authedPage,
    testUser,
  }) => {
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(FEED_URL, [{ guid: 'nff-menu', title: 'Menu Counted Post' }], {
      title: FEED_TITLE,
    });

    await authedPage.goto('/feeds');
    const feedsRow = authedPage.locator('.nav-row', { hasText: 'Feeds' }).first();
    await expect(feedsRow.locator('.nav-count')).toBeVisible({ timeout: 20_000 });

    await authedPage.getByRole('button', { name: 'Toggle filters' }).click();
    const menu = authedPage.getByRole('dialog', { name: 'Filter' });
    const off = authedPage.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT'
    );
    await menu.getByRole('button', { name: 'Hide unread counts' }).click();
    await off;
    await expect(menu.getByRole('button', { name: 'Show unread counts' })).toBeVisible();
    await expect(feedsRow.locator('.nav-count')).toHaveCount(0);
    await authedPage.keyboard.press('Escape');

    await feedsRow.getByRole('button', { name: 'Feeds' }).click({ button: 'right' });
    const on = authedPage.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT'
    );
    await authedPage.getByRole('menuitem', { name: 'Show unread counts' }).click();
    await on;
    await expect(feedsRow.locator('.nav-count')).toBeVisible();
  });
  test('with counts off, Feeds marks what is new since your last visit', async ({
    authedPage,
    testUser,
  }) => {
    const HOUR = 60 * 60 * 1000;
    await seedSubscription(testUser, { feedUrl: FEED_URL, title: FEED_TITLE });
    await seedFeedItems(
      FEED_URL,
      [
        {
          guid: 'nff-fresh',
          title: 'Fresh Visit Post',
          publishedAt: new Date(Date.now() - HOUR).toISOString(),
        },
        {
          guid: 'nff-before',
          title: 'Before Visit Post',
          publishedAt: new Date(Date.now() - 5 * DAY).toISOString(),
        },
      ],
      { title: FEED_TITLE }
    );

    await authedPage.goto('/feeds');
    await expect(
      authedPage.getByRole('link', { name: 'Fresh Visit Post', exact: true })
    ).toBeVisible({ timeout: 20_000 });
    await authedPage.getByRole('button', { name: 'Toggle filters' }).click();
    const off = authedPage.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT'
    );
    await authedPage
      .getByRole('dialog', { name: 'Filter' })
      .getByRole('button', { name: 'Hide unread counts' })
      .click();
    await off;
    // A first visit has nothing to mark.
    await expect(authedPage.getByRole('separator', { name: /Last visit/ })).toHaveCount(0);

    // As if the last look at Feeds was two days ago.
    await authedPage.evaluate(
      ({ did, at }) =>
        localStorage.setItem(
          `skyreader-feeds-visit:${did}`,
          JSON.stringify({ marker: null, lastSeen: at })
        ),
      { did: testUser.did, at: Date.now() - 2 * DAY }
    );
    await authedPage.goto('/home');
    const feedsRow = authedPage.locator('.nav-row', { hasText: 'Feeds' }).first();
    await expect(feedsRow.getByRole('img', { name: 'New since your last visit' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(feedsRow.locator('.nav-count')).toHaveCount(0);

    await feedsRow.getByRole('button', { name: 'Feeds' }).click();
    const line = authedPage.locator('.visit-line');
    await expect(line).toHaveText('Last visit · 2d ago');
    // The line sits between what's new and what came before.
    const order = await authedPage
      .locator('.article-list')
      .evaluate((list) =>
        [...list.querySelectorAll('.visit-line, .article-title')].map((el) =>
          el.classList.contains('visit-line') ? 'line' : el.textContent?.trim()
        )
      );
    expect(order.indexOf('line')).toBeGreaterThan(order.indexOf('Fresh Visit Post'));
    expect(order.indexOf('line')).toBeLessThan(order.indexOf('Before Visit Post'));
    // Being on Feeds is the looking: no dot there.
    await expect(feedsRow.getByRole('img', { name: 'New since your last visit' })).toHaveCount(0);
  });
});
