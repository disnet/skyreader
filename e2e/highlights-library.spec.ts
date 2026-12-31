import { test, expect } from './fixtures';
import { seedItemLabel, seedSavedArticle, type TestUser } from './seed';
import { PHONE, expectNoZoomingFields } from './ios-zoom';

// The highlights page is a library: narrow by view, tag, source and search, and
// pin and tag highlights in place. Pins and tags ride the highlights label like
// notes do, so they must survive a reload (i.e. reach D1).

const DAY = 24 * 60 * 60 * 1000;

async function seed(user: TestUser) {
  const articles = [
    {
      guid: 'lib-slow',
      title: 'The Craft of Slow Reading',
      highlights: [
        {
          id: 'hl-slow-1',
          exact: 'Reading slowly is a decision about attention.',
          tags: ['attention'],
        },
        { id: 'hl-slow-2', exact: 'We remember what we argue with.', note: 'Pairs with Adler' },
      ],
    },
    {
      guid: 'lib-garden',
      title: 'Digital Gardens and the Stream',
      highlights: [{ id: 'hl-garden-1', exact: 'The stream is optimised for recency.' }],
    },
  ];
  let n = 0;
  for (const article of articles) {
    await seedSavedArticle(user, {
      url: `https://example.com/${article.guid}`,
      title: article.title,
      itemGuid: article.guid,
      source: 'feed',
      domain: 'example.com',
      contentType: 'article',
    });
    await seedItemLabel(user, {
      itemKey: article.guid,
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: article.highlights.map(({ exact, ...rest }) => ({
          ...rest,
          selector: { type: 'TextQuoteSelector', exact },
          createdAt: Date.now() - ++n * DAY,
        })),
      }).replaceAll("'", "''"),
    });
  }
}

const labelWrite = (page: import('@playwright/test').Page) =>
  page.waitForResponse(
    (res) => res.url().includes('/api/highlights') && res.request().method() === 'POST'
  );

// The rail of filters, and a line for each highlight that opens.
test.describe('highlights library, in the old design', () => {
  test.use({ oldDesign: true });

  test('filters by tag, source and search', async ({ authedPage, testUser }) => {
    await seed(testUser);
    await authedPage.goto('/highlights');
    const rail = authedPage.getByRole('complementary', { name: 'Filter highlights' });
    const list = authedPage.locator('.highlight-list');
    await expect(list.locator('.highlight-row')).toHaveCount(3, { timeout: 15_000 });

    await rail.getByRole('button', { name: /attention/ }).click();
    await expect(list.locator('.highlight-row')).toHaveCount(1);
    await expect(list).toContainText('Reading slowly');
    await authedPage.getByRole('button', { name: 'Clear', exact: true }).click();

    await rail.getByRole('button', { name: /Digital Gardens/ }).click();
    await expect(list.locator('.highlight-row')).toHaveCount(1);
    await expect(list).toContainText('optimised for recency');
    await authedPage.getByRole('button', { name: 'Clear', exact: true }).click();

    // Search reaches notes, not just the passage.
    await rail.getByRole('searchbox', { name: 'Search highlights' }).fill('adler');
    await expect(list.locator('.highlight-row')).toHaveCount(1);
    await expect(list).toContainText('argue with');
    // What a search finds is opened. It can still be closed, and clearing the
    // search closes the rest.
    const lines = list.locator('.quote-btn');
    await expect(list.getByText('Pairs with Adler')).toBeVisible();
    await lines.click();
    await expect(lines).toHaveAttribute('aria-expanded', 'false');
    await rail.getByRole('searchbox', { name: 'Search highlights' }).fill('reading');
    await expect(list.locator('.quote-btn[aria-expanded="true"]')).not.toHaveCount(0);
    await rail.getByRole('searchbox', { name: 'Search highlights' }).fill('');
    await expect(lines).toHaveCount(3);
    await expect(list.locator('.quote-btn[aria-expanded="true"]')).toHaveCount(0);

    await rail.getByRole('searchbox', { name: 'Search highlights' }).fill('nothing matches this');
    await expect(authedPage.getByText('No highlights match.')).toBeVisible();
  });

  test('a long card counts every highlight, follows Expand all, and keeps your place', async ({
    authedPage,
    testUser,
  }) => {
    // More than one window of the list, one of them pinned.
    await seedSavedArticle(testUser, {
      url: 'https://example.com/lib-long',
      title: 'A Long Book',
      itemGuid: 'lib-long',
      source: 'feed',
      domain: 'example.com',
      contentType: 'article',
    });
    await seedItemLabel(testUser, {
      itemKey: 'lib-long',
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: Array.from({ length: 50 }, (_, n) => ({
          id: `hl-long-${n}`,
          selector: {
            type: 'TextQuoteSelector',
            exact: `Passage ${n}. ${n === 20 ? 'It goes on and on. '.repeat(200) : ''}`,
          },
          createdAt: Date.now() - DAY + n,
          ...(n === 0 ? { pinnedAt: Date.now() } : {}),
        })),
      }),
    });
    await authedPage.goto('/highlights');
    const card = authedPage.locator('.source-card');
    await expect(card.locator('.source-info')).toContainText('50 highlights', { timeout: 15_000 });
    await expect(card.locator('.source-info')).toContainText('1 pinned');

    // Closing a passage from its middle brings its line back, clear of the header.
    const long = card.getByRole('button', { name: /^Passage 20\./ });
    await long.click();
    await long.evaluate((el) => {
      const scroller = document.getElementById('app-scroll') ?? document.scrollingElement!;
      scroller.scrollBy(0, el.getBoundingClientRect().bottom - innerHeight / 2);
    });
    await expect.poll(async () => (await long.boundingBox())!.y).toBeLessThan(0);
    await long.evaluate((el: HTMLElement) => el.click());
    await expect(long).toHaveAttribute('aria-expanded', 'false');
    const header = (await card.locator('.source-header').boundingBox())!;
    expect((await long.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height - 1);

    // Opened by hand and by Expand all, then the lines that load later.
    await authedPage.getByRole('button', { name: 'Expand all' }).click();
    const lines = card.locator('.quote-btn');
    await expect(async () => {
      await lines.last().scrollIntoViewIfNeeded();
      await expect(lines).toHaveCount(50, { timeout: 500 });
    }).toPass();
    await expect(card.locator('.quote-btn[aria-expanded="true"]')).toHaveCount(50);
  });
});

test.describe('highlights library', () => {
  test('filters by tag, source and search, with no rail', async ({ authedPage, testUser }) => {
    await seed(testUser);
    await authedPage.goto('/highlights');
    const chips = authedPage.getByRole('group', { name: 'Filter highlights' });
    const search = authedPage.getByRole('searchbox', { name: 'Search highlights' });
    const list = authedPage.locator('.highlight-list');
    await expect(list.locator('.passage')).toHaveCount(3, { timeout: 15_000 });
    await expect(authedPage.getByRole('complementary', { name: 'Filter highlights' })).toHaveCount(
      0
    );

    await chips.getByRole('button', { name: '#attention' }).click();
    await expect(list.locator('.passage')).toHaveCount(1);
    await expect(list).toContainText('Reading slowly');
    await chips.getByRole('button', { name: '#attention' }).click();

    const garden = list.locator('.passage', { hasText: 'optimised for recency' });
    await garden.getByRole('button', { name: 'More' }).click();
    await authedPage.getByRole('menuitem', { name: 'Only this source' }).click();
    await expect(list.locator('.passage')).toHaveCount(1);
    await chips.getByRole('button', { name: /^Clear source filter/ }).click();
    await expect(list.locator('.passage')).toHaveCount(3);

    // Search reaches notes, not just the passage.
    await search.fill('adler');
    await expect(list.locator('.passage')).toHaveCount(1);
    await expect(list).toContainText('argue with');
    await search.fill('nothing matches this');
    await expect(authedPage.getByText('No highlights match.')).toBeVisible();
    await authedPage.getByRole('button', { name: 'Clear filters' }).click();
    await expect(list.locator('.passage')).toHaveCount(3);

    await authedPage.getByRole('button', { name: 'Sort: Newest' }).click();
    await authedPage.getByRole('menuitem', { name: 'By title' }).click();
    await expect(list.getByRole('heading').first()).toHaveText('Digital Gardens and the Stream');
  });

  test('a long list of tags waits behind the last chip', async ({ authedPage, testUser }) => {
    await seedSavedArticle(testUser, {
      url: 'https://example.com/lib-tags',
      title: 'Many Tags',
      itemGuid: 'lib-tags',
      source: 'feed',
    });
    await seedItemLabel(testUser, {
      itemKey: 'lib-tags',
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-tags',
            selector: { type: 'TextQuoteSelector', exact: 'Filed under everything.' },
            createdAt: Date.now(),
            tags: Array.from({ length: 12 }, (_, n) => `tag-${String(n).padStart(2, '0')}`),
          },
        ],
      }),
    });
    await authedPage.goto('/highlights');
    const chips = authedPage.getByRole('group', { name: 'Filter highlights' });
    const tags = chips.getByRole('button', { name: /^#tag-/ });
    await expect(tags).toHaveCount(8, { timeout: 15_000 });
    await chips.getByRole('button', { name: 'All 12 tags' }).click();
    await expect(tags).toHaveCount(12);
    // The one that's on stays when the rest are put away.
    await chips.getByRole('button', { name: '#tag-11' }).click();
    await chips.getByRole('button', { name: 'Fewer tags' }).click();
    await expect(tags).toHaveCount(9);
    await expect(chips.getByRole('button', { name: '#tag-11' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  test('titles scroll away with their cards, and a passage opens its article at it', async ({
    authedPage,
    testUser,
  }) => {
    const text = (n: number) => `Paragraph ${n} says one thing, and says it at some length.`;
    await seedSavedArticle(testUser, {
      url: 'https://example.com/lib-deep',
      title: 'A Deep Piece',
      itemGuid: 'lib-deep',
      source: 'feed',
      contentType: 'article',
      content: Array.from({ length: 60 }, (_, n) => `<p>${text(n)}</p>`).join(''),
    });
    const long = `It goes on. ${'And on, and further on. '.repeat(40)}`;
    await seedItemLabel(testUser, {
      itemKey: 'lib-deep',
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [long, ...Array.from({ length: 30 }, (_, n) => text(n + 20))].map(
          (exact, n) => ({
            id: `hl-deep-${n}`,
            selector: { type: 'TextQuoteSelector', exact },
            createdAt: Date.now() - DAY + n,
          })
        ),
      }),
    });
    await authedPage.goto('/highlights');
    const card = authedPage.locator('.source-card');
    await expect(card.locator('.source-info')).toContainText('31 highlights', { timeout: 15_000 });

    // Only a very long passage is cut.
    const first = card.locator('.passage').first();
    const cut = (await first.boundingBox())!.height;
    await expect(card.getByRole('button', { name: 'Show more' })).toHaveCount(1);
    await first.getByRole('button', { name: 'Show more' }).click();
    await expect.poll(async () => (await first.boundingBox())!.height).toBeGreaterThan(cut);
    await first.getByRole('button', { name: 'Show less' }).click();
    await expect.poll(async () => (await first.boundingBox())!.height).toBe(cut);

    const passage = card.getByRole('button', { name: text(45) });
    await passage.scrollIntoViewIfNeeded();
    await expect(card.getByRole('heading')).not.toBeInViewport();

    await passage.click();
    await expect(authedPage).toHaveURL(/read=/);
    await expect(authedPage.locator('.reader-body p', { hasText: text(45) })).toBeInViewport({
      timeout: 10_000,
    });

    // Only that once: closed and gone Forward to, it's where the reader left it.
    await authedPage.goBack();
    await expect(authedPage.locator('.reader-body')).toHaveCount(0);
    await authedPage.goForward();
    await expect(authedPage.locator('.reader-body')).toBeVisible();
    await authedPage.waitForTimeout(1500);
    await expect(authedPage.locator('.highlight-popover')).toHaveCount(0);
  });

  test('an article that is not on the device opens in the reader too, with its highlight', async ({
    authedPage,
    testUser,
  }) => {
    const url = 'https://example.com/never-saved';
    await seedItemLabel(testUser, {
      itemKey: url,
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-elsewhere',
            selector: { type: 'TextQuoteSelector', exact: 'Marked on another app.' },
            createdAt: Date.now() - DAY,
            sourceUrl: url,
            sourceTitle: 'Never Saved Here',
          },
        ],
      }),
    });
    let send = () => {};
    const sent = new Promise<void>((done) => (send = done));
    await authedPage.route('**/api/extract', async (route) => {
      await sent;
      await route.fulfill({
        json: {
          title: 'Never Saved Here',
          content: `<p>${'It starts elsewhere. '.repeat(20)}</p><p>Marked on another app.</p>`,
        },
      });
    });
    const tabs: string[] = [];
    authedPage.context().on('page', (tab) => tabs.push(tab.url()));

    await authedPage.goto('/highlights');
    const card = authedPage.locator('.source-card');
    const passage = card.getByRole('button', { name: 'Marked on another app.' });
    await passage.click({ timeout: 15_000 });
    await expect(card.locator('.source-info')).toContainText('Opening…');
    // Off to search meanwhile, it's given up on.
    await authedPage.keyboard.press('/');
    await expect(authedPage.getByTestId('search-overlay')).toBeVisible();
    await authedPage.keyboard.press('Escape');
    await expect(card.locator('.source-info')).not.toContainText('Opening…');
    await passage.click();
    send();
    const mark = authedPage.locator('.reader-body mark', { hasText: 'Marked on another app.' });
    await expect(mark).toBeVisible();
    expect(tabs).toEqual([]);

    // Its title does the same, and Back is the page of highlights.
    await authedPage.goBack();
    await expect(authedPage.locator('.reader-body')).toHaveCount(0);
    await card.getByRole('heading').getByRole('button').click();
    await expect(mark).toBeVisible();
    expect(tabs).toEqual([]);
  });

  test('a page saved apart from its highlights opens as the save, marked', async ({
    authedPage,
    testUser,
  }) => {
    const url = 'https://example.com/saved-later';
    await seedSavedArticle(testUser, {
      url,
      title: 'Saved Later',
      contentType: 'article',
      content: `<p>${'Kept with its text. '.repeat(30)}</p><p>Marked in a feed.</p>`,
    });
    await seedItemLabel(testUser, {
      itemKey: 'a-feed-post-long-gone',
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-apart',
            selector: { type: 'TextQuoteSelector', exact: 'Marked in a feed.' },
            createdAt: Date.now() - DAY,
            sourceUrl: url,
            sourceTitle: 'Saved Later',
          },
        ],
      }),
    });
    await authedPage.goto('/highlights');
    await authedPage.getByRole('button', { name: 'Marked in a feed.' }).click({ timeout: 15_000 });
    const body = authedPage.locator('.reader-body');
    await expect(body.locator('mark', { hasText: 'Marked in a feed.' })).toBeVisible();
    await expect(body).toContainText('Kept with its text.');
  });

  test('a pin and a new tag survive a reload', async ({ authedPage, testUser }) => {
    await seed(testUser);
    await authedPage.goto('/highlights');
    const row = authedPage.locator('.passage', { hasText: 'optimised for recency' });
    await expect(row).toBeVisible({ timeout: 15_000 });

    // The menu shows without hovering, and has everything: readers couldn't find buttons
    // that only came up on hover.
    await row.getByRole('button', { name: 'More' }).click();
    await expect(authedPage.getByRole('menuitem', { name: 'Publish to Margin' })).toBeVisible();
    let written = labelWrite(authedPage);
    await authedPage.getByRole('menuitem', { name: 'Pin to top' }).click();
    await written;

    const pinned = authedPage.locator('.pinned-card', { hasText: 'optimised for recency' });
    await expect(pinned).toBeVisible();
    // It's still under its article too.
    await expect(authedPage.locator('.source-card')).toHaveCount(2);
    // A pinned card has no room for the button, so its menu offers Publish.
    await pinned.getByRole('button', { name: '⋯' }).click();
    await expect(authedPage.getByRole('menuitem', { name: 'Publish to Margin' })).toBeVisible();
    await authedPage.keyboard.press('Escape');

    const other = authedPage.locator('.passage', { hasText: 'argue with' });
    await other.hover();
    await other.getByRole('button', { name: 'Tag' }).click();
    written = labelWrite(authedPage);
    await authedPage.getByRole('textbox', { name: 'Tag name' }).fill('memory');
    await authedPage.keyboard.press('Enter');
    await written;
    await authedPage.keyboard.press('Escape');

    await authedPage.reload();
    await expect(
      authedPage.locator('.pinned-card', { hasText: 'optimised for recency' })
    ).toBeVisible({ timeout: 15_000 });
    await authedPage
      .getByRole('group', { name: 'Filter highlights' })
      .getByRole('button', { name: '#memory' })
      .click();
    await expect(authedPage.locator('.highlight-list .passage')).toHaveCount(1);
    await expect(authedPage.locator('.highlight-list')).toContainText('argue with');
  });

  test('a filtered tag that is gone can still be cleared, and what is public says so', async ({
    authedPage,
    testUser,
  }) => {
    await seedItemLabel(testUser, {
      itemKey: 'lib-gone',
      itemType: 'article',
      label: 'highlights',
      props: JSON.stringify({
        highlights: [
          {
            id: 'hl-gone',
            selector: { type: 'TextQuoteSelector', exact: 'Its article is not here any more.' },
            createdAt: Date.now(),
            tags: ['fleeting'],
            marginUri: `at://${testUser.did}/at.margin.note/3kgone`,
            marginRkey: '3kgone',
          },
        ],
      }),
    });
    await authedPage.goto('/highlights');
    const passage = authedPage.locator('.passage');
    await expect(passage).toContainText('On Margin', { timeout: 15_000 });
    // With nothing to open, its words aren't a button.
    await expect(passage.getByRole('button', { name: 'Its article is not' })).toHaveCount(0);

    const chips = authedPage.getByRole('group', { name: 'Filter highlights' });
    // What the sync with Margin is doing shares the filters' row, at the end of it.
    const [sync, filters, card] = await Promise.all(
      [
        authedPage.locator('.margin-sync .status'),
        chips,
        authedPage.locator('.library.wide .results'),
      ].map(async (part) => (await part.boundingBox())!)
    );
    expect(sync.y).toBeCloseTo(filters.y, 0);
    expect(sync.x + sync.width).toBeCloseTo(card.x + card.width, 0);

    await chips.getByRole('button', { name: '#fleeting' }).click();
    await passage.getByRole('button', { name: 'More' }).click();
    await authedPage.getByRole('menuitem', { name: 'Tag' }).click();
    await authedPage.getByRole('textbox', { name: 'Tag name' }).press('Backspace');
    await expect(passage).toHaveCount(0);
    await chips.getByRole('button', { name: '#fleeting' }).click();
    await expect(passage).toHaveCount(1);
  });

  // Each device used to send the item's whole list, so the second to reconnect undid
  // what the first had done.
  test('two devices offline at once keep what each did to one article', async ({
    authedPage: laptop,
    testUser,
    browser,
  }) => {
    await seed(testUser);
    const phoneContext = await browser.newContext({
      storageState: await laptop.context().storageState(),
    });
    const phone = await phoneContext.newPage();
    const pin = async (page: typeof laptop, text: string) => {
      const passage = page.locator('.passage', { hasText: text });
      await passage.hover();
      await passage.getByRole('button', { name: 'Pin to top' }).click();
    };
    for (const page of [laptop, phone]) {
      await page.goto('/highlights');
      await expect(page.locator('.passage')).toHaveCount(3, { timeout: 15_000 });
      await page.context().setOffline(true);
    }

    await pin(laptop, 'argue with');
    await expect(laptop.locator('.pinned-card')).toHaveCount(1);
    await pin(phone, 'Reading slowly');
    await expect(phone.locator('.pinned-card')).toHaveCount(1);

    for (const page of [laptop, phone]) {
      const written = labelWrite(page);
      await page.context().setOffline(false);
      expect((await written).ok()).toBe(true);
    }

    await laptop.reload();
    await expect(laptop.locator('.pinned-card')).toHaveCount(2, { timeout: 15_000 });
    await expect(laptop.locator('.pinned-card', { hasText: 'argue with' })).toBeVisible();
    await expect(laptop.locator('.pinned-card', { hasText: 'Reading slowly' })).toBeVisible();
    await phoneContext.close();
  });

  test.describe('on a phone', () => {
    test.use(PHONE);

    test('gathers highlights under their title, whole and with their notes', async ({
      authedPage,
      testUser,
    }) => {
      await seed(testUser);
      await authedPage.goto('/highlights');
      const cards = authedPage.locator('.source-card');
      await expect(cards).toHaveCount(2, { timeout: 15_000 });
      const slow = cards.filter({
        has: authedPage.getByRole('heading', { name: 'The Craft of Slow Reading' }),
      });
      await expect(slow.locator('.highlight-row')).toHaveCount(2);
      await expect(slow).toContainText('2 highlights');

      // The note is there from the start; opening the line shows what can be done with it.
      await expect(slow.getByText('Pairs with Adler')).toBeVisible();
      const line = slow.getByRole('button', { name: /argue with/ });
      await expect(slow.getByRole('button', { name: 'Tag' })).toHaveCount(0);
      await line.click();
      await expect(line).toHaveAttribute('aria-expanded', 'true');
      await expect(slow.getByRole('button', { name: 'Tag' })).toBeVisible();

      // Expand all opens the rest too; Collapse all closes every one.
      const lines = authedPage.locator('.highlight-list .quote-btn');
      await authedPage.getByRole('button', { name: 'Expand all' }).click();
      for (const l of await lines.all()) await expect(l).toHaveAttribute('aria-expanded', 'true');
      await authedPage.getByRole('button', { name: 'Collapse all' }).click();
      for (const l of await lines.all()) await expect(l).toHaveAttribute('aria-expanded', 'false');

      // The title opens the article.
      await slow.getByRole('button', { name: 'The Craft of Slow Reading' }).click();
      await expect(authedPage).toHaveURL(/read=/);
    });

    test('its fields are big enough that iOS does not zoom, and a source can be chosen', async ({
      authedPage,
      testUser,
    }) => {
      await seed(testUser);
      await authedPage.goto('/highlights');
      const row = authedPage.locator('.highlight-row', { hasText: 'optimised for recency' });
      await expect(row).toBeVisible({ timeout: 15_000 });
      await expectNoZoomingFields(authedPage, '/highlights');

      // No rail on a phone: the row's menu narrows to its source instead.
      await row.getByRole('button', { name: /optimised for recency/ }).click();
      await row.getByRole('button', { name: '⋯' }).click();
      await authedPage.getByRole('menuitem', { name: 'Only this source' }).click();
      await expect(authedPage.locator('.highlight-list .highlight-row')).toHaveCount(1);
      await expect(authedPage.getByRole('button', { name: /^Clear source filter/ })).toBeVisible();
    });
  });
});
