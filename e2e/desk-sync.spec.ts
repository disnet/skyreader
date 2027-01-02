import { test, expect } from './fixtures';
import {
  cleanupFeedItems,
  grantCoreScopes,
  seedFeedItems,
  seedSavedArticle,
  seedSubscription,
  type TestUser,
} from './seed';
import type { Browser, Page } from '@playwright/test';

// The Desk on two of a reader's devices: what's pinned on one, and its order, is on the
// other at its next look at the server.

const paragraphs = '<p>A paragraph about reading on the web.</p>'.repeat(30);

async function seedPiece(user: TestUser, title: string) {
  const host = `${title.toLowerCase()}.example`;
  const rkey = await seedSavedArticle(user, {
    url: `https://${host}/essay`,
    title,
    domain: host,
    contentType: 'article',
    content: paragraphs,
    wordCount: 900,
  });
  return { key: `at://${user.did}/app.skyreader.feed.saved/${rkey}`, title };
}

/** What a device had on its Desk before Desks were synced. */
async function hadOnDesk(page: Page, user: TestUser, ...pieces: { key: string; title: string }[]) {
  const entries = pieces.map(({ key, title }) => ({
    ...{ key, title, source: `${title.toLowerCase()}.example`, progressKeys: [key] },
  }));
  await page.addInitScript(
    ([key, stored]) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, stored);
    },
    [`skyreader-desk:${user.did}`, JSON.stringify({ entries, recent: [] })]
  );
}

/** Another browser, signed in as the same reader. */
async function anotherDevice(browser: Browser, page: Page): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(await page.context().cookies());
  const session = await page.evaluate(() => localStorage.getItem('skyreader-auth')!);
  await context.addInitScript((auth) => localStorage.setItem('skyreader-auth', auth), session);
  return context.newPage();
}

const desk = (page: Page) => page.getByRole('region', { name: "What you're reading" });
const expectDesk = (page: Page, ...titles: string[]) =>
  expect
    .poll(
      () =>
        desk(page)
          .getByRole('button', { name: /^(Unpin|Close) “/ })
          .evaluateAll((buttons) =>
            buttons.map((b) => /“(.*)”/.exec(b.getAttribute('aria-label')!)![1])
          ),
      { timeout: 20_000 }
    )
    .toEqual(titles);
const labelSent = (page: Page, method: string) =>
  page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/labels' && r.request().method() === method && r.ok()
  );

test.use({ viewport: { width: 1440, height: 900 } });

test('two Desks become one, and follow each other from there, offline too', async ({
  authedPage: laptop,
  testUser,
  browser,
}) => {
  const [one, two] = [await seedPiece(testUser, 'First'), await seedPiece(testUser, 'Second')];
  await hadOnDesk(laptop, testUser, one);
  const joined = laptop.waitForResponse('**/api/labels/bulk');
  await laptop.goto('/');
  await expectDesk(laptop, 'First');
  await joined;

  const desktop = await anotherDevice(browser, laptop);
  await hadOnDesk(desktop, testUser, two);
  await desktop.goto('/');
  await expectDesk(desktop, 'First', 'Second');
  await laptop.goto('/');
  await expectDesk(laptop, 'First', 'Second');

  // Taken off without a connection, it goes from the other one later.
  await desktop.context().setOffline(true);
  await desk(desktop).getByRole('button', { name: 'Unpin “First”' }).click();
  await expectDesk(desktop, 'Second');
  const sent = labelSent(desktop, 'DELETE');
  await desktop.context().setOffline(false);
  await sent;
  await laptop.goto('/');
  await expectDesk(laptop, 'Second');
  await desktop.context().close();
});

test('pinning a post from a feed saves it, and it is on the other device', async ({
  authedPage: laptop,
  testUser,
  browser,
}) => {
  await grantCoreScopes(testUser);
  const feedUrl = `https://desk-sync-${testUser.did.slice(-8)}.example/feed`;
  await seedSubscription(testUser, { feedUrl, title: 'Desk Sync Feed' });
  await seedFeedItems(feedUrl, [{ guid: `${feedUrl}#1`, title: 'Post', content: paragraphs }]);
  try {
    await laptop.goto('/feeds');
    await laptop.getByRole('button', { name: 'Reader', exact: true }).click({ timeout: 20_000 });
    const reader = laptop.locator('.reader-overlay');
    const sent = labelSent(laptop, 'POST');
    await reader.getByRole('button', { name: 'Pin', exact: true }).click({ timeout: 15_000 });
    await sent;

    const desktop = await anotherDevice(browser, laptop);
    await desktop.goto('/');
    await expectDesk(desktop, 'Post');
    await desktop.goto('/saved');
    await expect(desktop.locator('.bookmark-title')).toHaveText('Post');
    await desktop.context().close();
  } finally {
    await cleanupFeedItems(feedUrl);
  }
});
