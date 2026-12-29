import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  seedFeedItems,
  seedFeedsVisit,
  seedItemLabel,
  seedSubscription,
  type TestUser,
} from './seed';

/**
 * Feeds by site: each site the reader follows with its latest few posts, an
 * option beside List and Expand.
 */
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

const FIELD = 'https://field.example.com/feed.xml';
const DAILY = 'https://daily.example.com/feed.xml';
const SELDOM = 'https://seldom.example.com/feed.xml';

const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

async function seedSites(user: TestUser) {
  await seedSubscription(user, { feedUrl: FIELD, title: 'Field notes', category: 'Nature' });
  await seedSubscription(user, { feedUrl: DAILY, title: 'The Daily Example' });
  await seedSubscription(user, { feedUrl: SELDOM, title: 'Seldom' });
  await seedFeedItems(
    FIELD,
    [
      {
        guid: 'owls',
        title: 'What the owls were saying',
        publishedAt: ago(2),
        summary: 'Two of them, most of the night, and I think they were arguing about the barn.',
        content: '<p>I wish to speak a word for owls.</p>',
      },
      { guid: 'moss', title: 'A year of moss', publishedAt: ago(26) },
      { guid: 'frost', title: 'Frost on the inside', publishedAt: ago(50) },
      { guid: 'gate', title: 'The gate that would not shut', publishedAt: ago(75) },
    ],
    { title: 'Field notes', siteUrl: 'https://field.example.com' }
  );
  await seedFeedItems(
    DAILY,
    [
      ...['May', 'April'].map((month, i) => ({
        guid: `thread-${i}`,
        title: `Open thread: ${month}`,
        publishedAt: ago(30 + i),
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        guid: `daily-${i}`,
        title: `Daily story ${i + 1}`,
        publishedAt: ago(32 + i),
      })),
    ],
    { title: 'The Daily Example', siteUrl: 'https://daily.example.com' }
  );
  await seedFeedItems(
    SELDOM,
    [{ guid: 'quiet', title: 'On being quiet', publishedAt: ago(24 * 60) }],
    { title: 'Seldom', siteUrl: 'https://seldom.example.com' }
  );
}

async function openSites(page: Page) {
  await page.goto('/feeds');
  await page.getByRole('button', { name: 'Sites view' }).click();
  await expect(card(page, 'Field notes')).toBeVisible();
}

test.beforeEach(async ({ testUser }) => seedSites(testUser));

test.afterEach(async () => {
  await Promise.all([FIELD, DAILY, SELDOM].map(cleanupFeedItems));
});

test('gives each site a few posts, and stays on', async ({ authedPage: page }) => {
  await page.goto('/feeds');
  // An option: the list is still what shows first.
  await expect(page.locator('[data-site]')).toHaveCount(0);
  await openSites(page);

  await expect(page.locator('[data-site]')).toHaveCount(3);
  await expect(card(page, 'Field notes').locator('[data-post]')).toHaveCount(3);
  await expect(card(page, 'The Daily Example').locator('[data-post]')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'This week' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'A while ago' })).toBeVisible();
  await expect(page.getByText('That’s all of it.')).toBeVisible();

  await page.reload();
  await expect(card(page, 'Field notes')).toBeVisible();
  await page.getByRole('button', { name: 'List view' }).click();
  await expect(page.locator('[data-site]')).toHaveCount(0);
});

test('marks what is new since the last visit', async ({ authedPage: page, testUser }) => {
  await seedFeedsVisit(testUser, Date.now() - 5 * HOUR);
  await page.reload();
  await openSites(page);
  await expect(page.getByRole('heading', { name: /^Since/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Earlier this week' })).toBeVisible();
  await expect(page.locator('.title.new')).toHaveText(['What the owls were saying']);
});

test('opens a post in the reader, and again after a reload', async ({ authedPage: page }) => {
  await openSites(page);
  await card(page, 'Field notes').getByRole('link', { name: 'What the owls were saying' }).click();
  await expect(page.getByText('I wish to speak a word for owls.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('I wish to speak a word for owls.')).toBeVisible();
  await page.keyboard.press('Escape');
  const title = card(page, 'Field notes').getByRole('link', { name: 'What the owls were saying' });
  await expect(title).toBeVisible();
  await expect(title).toHaveClass(/read/);
});

test('room: lots has the first lines, a line has one post, none is off the page', async ({
  authedPage: page,
}) => {
  await openSites(page);
  const field = card(page, 'Field notes');
  const give = async (name: string, room: string) => {
    const saved = page.waitForResponse(
      (r) => r.url().includes('/api/sites/') && r.request().method() === 'PATCH'
    );
    await page.getByRole('button', { name: `More for ${name}` }).click();
    await page.getByRole('menuitem', { name: room, exact: true }).click();
    expect((await saved).ok()).toBe(true);
  };
  await give('Field notes', 'Lots');
  await expect(field.getByText('arguing about the barn')).toBeVisible();

  await give('Field notes', 'A line');
  await expect(field.locator('[data-post]')).toHaveCount(1);
  await page.reload();
  await expect(field.locator('[data-post]')).toHaveCount(1);

  await give('Seldom', 'None');
  await expect(card(page, 'Seldom')).toHaveCount(0);
  await page.getByRole('button', { name: 'Seldom isn’t shown here' }).click();
  const room = page.getByRole('group', { name: 'How much of Seldom to show' });
  await expect(room.getByRole('button', { name: 'None' })).toHaveAttribute('aria-pressed', 'true');
  await room.getByRole('button', { name: 'Some' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(card(page, 'Seldom')).toBeVisible();
});

test('a site’s own page says what each amount shows', async ({ authedPage: page }) => {
  await openSites(page);
  await card(page, 'Field notes').getByRole('link', { name: 'Field notes' }).click();
  await expect(page.getByRole('heading', { name: 'How much to show in Feeds' })).toBeVisible();
  await expect(page.getByText('Its three newest titles.')).toBeVisible();
  await page.getByRole('button', { name: 'A line' }).click();
  await expect(page.getByText('Its newest title.')).toBeVisible();
  await page.getByRole('button', { name: 'None' }).click();
  await expect(page.getByText('You still follow it')).toBeVisible();
});

test('hides a post, then every one like it', async ({ authedPage: page }) => {
  await openSites(page);
  const daily = card(page, 'The Daily Example');
  await expect(daily.getByText('Open thread: April')).toBeVisible();
  await daily.getByText('Open thread: May').hover();
  await daily.getByRole('button', { name: 'Hide: Open thread: May' }).click();
  await expect(daily.getByText('Open thread: May')).toHaveCount(0);
  await expect(daily.locator('[data-post]')).toHaveCount(3);

  await page.getByRole('button', { name: 'Hide every “Open thread”' }).click();
  await expect(daily.getByText(/Open thread/)).toHaveCount(0);

  // On the site's own page they're there, with the reason.
  let asked = 0;
  page.on('request', (r) => {
    if (/\/api\/sites\/[^/]+\/posts/.test(r.url())) asked++;
  });
  await daily.getByRole('link', { name: 'The Daily Example' }).click();
  const april = page.locator('[data-hidden-post="thread-1"]');
  await expect(april).toContainText('Title has “Open thread:”');
  await page.getByRole('button', { name: /^Stop hiding/ }).click();
  await expect(april).toHaveCount(0);
  await page.getByRole('button', { name: 'Show Open thread: May' }).click();
  await expect(page.locator('[data-hidden-post]')).toHaveCount(0);
  expect(asked).toBe(1);
});

test('hides some posts by what is in the title', async ({ authedPage: page }) => {
  await openSites(page);
  await page.getByRole('button', { name: 'More for The Daily Example' }).click();
  await page.getByRole('menuitem', { name: 'Hide some posts…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Hide some posts' });
  await expect(dialog.getByRole('button', { name: 'Nothing matches yet' })).toBeDisabled();
  await dialog.getByLabel('Words in the title').fill('STORY');
  await dialog.getByRole('button', { name: 'Hide these 6, and any like them' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card(page, 'The Daily Example').locator('[data-post]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(card(page, 'The Daily Example').locator('[data-post]')).toHaveCount(3);
});

test('goes from post to post by keyboard, and saves one', async ({ authedPage: page }) => {
  await openSites(page);
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await expect(
    card(page, 'Field notes').getByRole('link', { name: 'A year of moss' })
  ).toBeFocused();
  await page.keyboard.press('s');
  const moss = page.locator('[data-post="moss"]');
  await expect(moss.getByText('In your Queue')).toBeAttached();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/read=/);

  // On from there, not from the top.
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/read=/);
  await page.keyboard.press('j');
  await expect(page.getByRole('link', { name: 'Frost on the inside' })).toBeFocused();
  await page.getByRole('button', { name: 'Hide: Frost on the inside' }).press('Enter');
  await expect(page.getByRole('link', { name: 'The gate that would not shut' })).toBeFocused();
});

test('unfollowing from a site’s page goes back to the rest', async ({ authedPage: page }) => {
  await openSites(page);
  await card(page, 'Seldom').getByRole('link', { name: 'Seldom' }).click();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Unfollow' }).click();
  await expect(card(page, 'Field notes')).toBeVisible();
  await expect(page).toHaveURL(/\/feeds$/);
  await expect(card(page, 'Seldom')).toHaveCount(0);
});

test('a one-line site’s menu can be used on a wide window', async ({ authedPage: page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openSites(page);
  const menu = page.getByRole('button', { name: 'More for Seldom' });
  await menu.click();
  await page.getByRole('menuitem', { name: 'A line' }).click();
  await menu.click();
  // Clicks where it is, which fails if something cuts it off.
  await page.getByRole('menuitem', { name: 'Some', exact: true }).click();
  await expect(card(page, 'Seldom').getByRole('link', { name: 'Seldom' })).toBeVisible();
});

test('a new site’s older posts are not marked as opened', async ({
  authedPage: page,
  testUser,
}) => {
  await seedItemLabel(testUser, {
    itemKey: 'moss',
    itemType: 'article',
    label: 'read',
    props: JSON.stringify({ skipped: true }),
  });
  await page.reload();
  await openSites(page);
  const moss = card(page, 'Field notes').getByRole('link', { name: 'A year of moss' });
  await expect(moss).not.toHaveClass(/read/);
  await moss.click();
  await page.keyboard.press('Escape');
  await expect(moss).toHaveClass(/read/);
});

test('shows just a folder’s sites', async ({ authedPage: page }) => {
  await openSites(page);
  await page.goto('/feeds?category=Nature');
  await expect(card(page, 'Field notes')).toBeVisible();
  await expect(page.locator('[data-site]')).toHaveCount(1);
});

test.describe('by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  // Sent to the row itself: a banner arriving mid-swipe moves what's under a point.
  async function swipe(page: Page, post: string, by: number) {
    await page.locator(`[data-post="${post}"]`).evaluate((row, by) => {
      const send = (type: string, x: number | null) => {
        const touches =
          x === null ? [] : [new Touch({ identifier: 1, target: row, clientX: x, clientY: 0 })];
        row.dispatchEvent(new TouchEvent(type, { touches, bubbles: true, cancelable: true }));
      };
      send('touchstart', 200);
      for (let i = 1; i <= 6; i++) send('touchmove', 200 + (by * i) / 6);
      send('touchend', null);
    }, by);
  }

  test('a swipe right saves, and left hides', async ({ authedPage: page }) => {
    await page.goto('/feeds');
    await page.getByRole('button', { name: 'View options' }).click();
    await page.getByRole('button', { name: 'Sites', exact: true }).click();
    await page.keyboard.press('Escape');
    const field = card(page, 'Field notes');
    await expect(field).toBeVisible();
    await swipe(page, 'owls', 110);
    await expect(page.locator('[data-post="owls"]').getByText('In your Queue')).toBeAttached();
    await swipe(page, 'moss', -110);
    await expect(page.locator('[data-post="moss"]')).toHaveCount(0);
    // The next one takes its place.
    await expect(field.locator('[data-post]')).toHaveCount(3);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('[data-post="moss"]')).toBeVisible();
  });
});
